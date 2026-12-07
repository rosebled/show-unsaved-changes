// Differential test harness: drives Scintilla's CellBuffer with change history on,
// exactly as Notepad++'s change history does, and prints the per-line marks that
// Document::GetMark would report. Compares against the TypeScript port.
//
// Script input (stdin or a file argument):
//   I <pos> <text>     insert text (escapes: \n \r \t \\)
//   D <pos> <len>      delete len characters
//   U [n]              undo n undo groups (default 1); not part of a group's own edits
//   R [n]              redo n
//   S                  set save point
//   C                  clear change history (SCI_EMPTYUNDOBUFFER + reset), as Notepad++ does
//   F <pos> <len> <t>  one change event: delete then insert (same undo group)
//
// Every operation is wrapped in BeginUndoAction/EndUndoAction: one scripted operation is
// one undo step, mirroring how the extension maps one VS Code change event to one group.
//   M                  print "M <digits>" with one digit per line (0 none, 1..4 edition)
//   T                  print "T <text>" (escaped), for diagnostics
//   X                  print "X <pos>:<bits> ..." deletion points, for diagnostics

#include <cassert>
#include <cstddef>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

#include "ScintillaTypes.h"

#include "Debugging.h"

#include "Position.h"
#include "SplitVector.h"
#include "Partitioning.h"
#include "RunStyles.h"
#include "SparseVector.h"
#include "ChangeHistory.h"
#include "CellBuffer.h"
#include "UndoHistory.h"

using namespace Scintilla;
using namespace Scintilla::Internal;

// Scintilla's debug hooks live in the platform layer, which this harness does not use.
namespace Scintilla::Internal::Platform {
void DebugPrintf(const char *format, ...) noexcept {
	(void)format;
}
bool ShowAssertionPopUps(bool) noexcept {
	return false;
}
void Assert(const char *c, const char *file, int line) noexcept {
	std::fprintf(stderr, "Assertion failed: %s at %s:%d\n", c, file, line);
	std::abort();
}
}

namespace {

std::string Escape(const std::string &text) {
	std::string out;
	for (const char c : text) {
		switch (c) {
		case '\n': out += "\\n"; break;
		case '\r': out += "\\r"; break;
		case '\t': out += "\\t"; break;
		case '\\': out += "\\\\"; break;
		default: out += c;
		}
	}
	return out;
}

std::string Unescape(const std::string &text) {
	std::string out;
	for (size_t i = 0; i < text.size(); i++) {
		if (text[i] == '\\' && i + 1 < text.size()) {
			i++;
			switch (text[i]) {
			case 'n': out += '\n'; break;
			case 'r': out += '\r'; break;
			case 't': out += '\t'; break;
			case '\\': out += '\\'; break;
			default: out += text[i]; break;
			}
		} else {
			out += text[i];
		}
	}
	return out;
}

std::string BufferText(const CellBuffer &cb) {
	std::string text(static_cast<size_t>(cb.Length()), '\0');
	cb.GetCharRange(text.data(), 0, cb.Length());
	return text;
}

int LineState(const CellBuffer &cb, Sci::Line line) {
	const Sci::Position start = cb.LineStart(line);
	const Sci::Position lineNext = (line + 1 < cb.Lines()) ? cb.LineStart(line + 1) : cb.Length();
	unsigned int marksEdition = 0;

	for (Sci::Position position = start; position < lineNext;) {
		const int edition = cb.EditionAt(position);
		if (edition) {
			marksEdition |= 1u << (edition - 1);
		}
		const Sci::Position next = cb.EditionEndRun(position);
		if (next <= position) {
			break;
		}
		position = next;
	}

	const Sci::Position lineEnd = cb.LineEnd(line);
	for (Sci::Position position = start; position <= lineEnd;) {
		marksEdition |= cb.EditionDeletesAt(position);
		const Sci::Position next = cb.EditionNextDelete(position);
		if (next <= position) {
			break;
		}
		position = next;
	}

	int state = 0;
	for (int bit = 0; bit < 4; bit++) {
		if (marksEdition & (1u << bit)) {
			state = bit + 1;
		}
	}
	return state;
}

} // namespace

int main(int argc, char **argv) {
	std::string script;
	if (argc > 1) {
		FILE *f = std::fopen(argv[1], "rb");
		if (!f) {
			std::fprintf(stderr, "cannot open %s\n", argv[1]);
			return 2;
		}
		char buffer[4096];
		size_t read = 0;
		while ((read = std::fread(buffer, 1, sizeof(buffer), f)) != 0) {
			script.append(buffer, read);
		}
		std::fclose(f);
	} else {
		char buffer[4096];
		size_t read = 0;
		while ((read = std::fread(buffer, 1, sizeof(buffer), stdin)) != 0) {
			script.append(buffer, read);
		}
	}

	CellBuffer cb(false, false);
	cb.ChangeHistorySet(true);

	std::vector<std::string> lines;
	size_t position = 0;
	while (position <= script.size()) {
		const size_t end = script.find('\n', position);
		if (end == std::string::npos) {
			lines.push_back(script.substr(position));
			break;
		}
		lines.push_back(script.substr(position, end - position));
		position = end + 1;
	}

	for (const std::string &raw : lines) {
		const size_t comment = raw.find('#');
		const std::string line = (comment == std::string::npos) ? raw : raw.substr(0, comment);
		if (line.empty()) {
			continue;
		}

		const char operation = line[0];
		size_t index = 1;

		auto skipSpace = [&]() {
			while (index < line.size() && line[index] == ' ') {
				index++;
			}
		};

		auto readInt = [&](long long &value) -> bool {
			skipSpace();
			const size_t begin = index;
			if (index < line.size() && (line[index] == '-' || line[index] == '+')) {
				index++;
			}
			while (index < line.size() && line[index] >= '0' && line[index] <= '9') {
				index++;
			}
			if (index == begin) {
				return false;
			}
			value = std::strtoll(line.c_str() + begin, nullptr, 10);
			return true;
		};

		auto readText = [&]() -> std::string {
			// exactly one separating space precedes the text, which may itself contain spaces
			if (index < line.size() && line[index] == ' ') {
				index++;
			}
			return Unescape(line.substr(index));
		};

		long long a = 0;
		long long b = 0;

		switch (operation) {
		case 'I': {
			if (!readInt(a)) {
				break;
			}
			const std::string text = readText();
			bool startSequence = false;
			// one scripted operation is one undo step, as one VS Code change event is
			cb.BeginUndoAction();
			cb.InsertString(a, text.data(), static_cast<Sci::Position>(text.size()), startSequence);
			cb.EndUndoAction();
			break;
		}
		case 'D': {
			if (!readInt(a) || !readInt(b)) {
				break;
			}
			bool startSequence = false;
			cb.BeginUndoAction();
			cb.DeleteChars(a, b, startSequence);
			cb.EndUndoAction();
			break;
		}
		case 'F': {
			if (!readInt(a) || !readInt(b)) {
				break;
			}
			const std::string text = readText();
			bool startSequence = false;
			cb.BeginUndoAction();
			if (b > 0) {
				cb.DeleteChars(a, b, startSequence);
			}
			if (!text.empty()) {
				cb.InsertString(a, text.data(), static_cast<Sci::Position>(text.size()), startSequence);
			}
			cb.EndUndoAction();
			break;
		}
		case 'U': {
			const int groups = readInt(a) ? static_cast<int>(a) : 1;
			for (int group = 0; group < groups; group++) {
				const int steps = cb.StartUndo();
				if (steps == 0) {
					break;
				}
				for (int step = 0; step < steps; step++) {
					cb.PerformUndoStep();
				}
			}
			break;
		}
		case 'R': {
			const int groups = readInt(a) ? static_cast<int>(a) : 1;
			for (int group = 0; group < groups; group++) {
				const int steps = cb.StartRedo();
				if (steps == 0) {
					break;
				}
				for (int step = 0; step < steps; step++) {
					cb.PerformRedoStep();
				}
			}
			break;
		}
		case 'S':
			cb.SetSavePoint();
			break;
		case 'C':
			// Notepad_plus::clearChangesHistory: SCI_EMPTYUNDOBUFFER then toggle change history
			cb.DeleteUndoHistory();
			cb.ChangeHistorySet(false);
			cb.ChangeHistorySet(true);
			break;
		case 'M': {
			std::string digits;
			for (Sci::Line lineNumber = 0; lineNumber < cb.Lines(); lineNumber++) {
				digits += static_cast<char>('0' + LineState(cb, lineNumber));
			}
			std::printf("M %s\n", digits.c_str());
			std::fflush(stdout);
			break;
		}
		case 'X': {
			std::string points;
			for (Sci::Position position = 0; position <= cb.Length();) {
				const unsigned int bits = cb.EditionDeletesAt(position);
				if (bits) {
					char entry[64];
					std::snprintf(entry, sizeof(entry), "%s%zd:%u", points.empty() ? "" : " ", position, bits);
					points += entry;
				}
				const Sci::Position next = cb.EditionNextDelete(position);
				if (next <= position) {
					break;
				}
				position = next;
			}
			std::printf("X%s\n", points.empty() ? "" : (" " + points).c_str());
			std::fflush(stdout);
			break;
		}
		case 'W': {
			// every position, to see keys that PositionNext might skip
			std::printf("W len=%zd:", cb.Length());
			for (Sci::Position position = 0; position <= cb.Length(); position++) {
				const unsigned int bits = cb.EditionDeletesAt(position);
				const int edition = cb.EditionAt(position);
				if (bits || edition) {
					std::printf(" %zd%d/%u", position, edition, bits);
				}
			}
			std::printf(" next:");
			for (Sci::Position position = 0; position <= cb.Length();) {
				const Sci::Position next = cb.EditionNextDelete(position);
				std::printf(" %zd", next);
				if (next <= position) break;
				position = next;
			}
			std::printf("\n");
			std::fflush(stdout);
			break;
		}
		case 'T':
			std::printf("T %s\n", Escape(BufferText(cb)).c_str());
			std::fflush(stdout);
			break;
		default:
			break;
		}
	}

	return 0;
}
