#!/usr/bin/env bash
# Builds the differential test harness against the real Scintilla sources.
#
# Scintilla is downloaded (once) into test/cpp/scintilla and is not committed;
# the version is pinned so the harness always compares against known sources.
set -euo pipefail

version='560'
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$here/scintilla"
binary="$here/harness"

if [ ! -d "$root/src" ]; then
    archive="$here/scintilla.tgz"
    if [ ! -f "$archive" ]; then
        echo "downloading Scintilla $version"
        curl -sSL -o "$archive" "https://www.scintilla.org/scintilla$version.tgz"
    fi
    tar xzf "$archive" -C "$here"
fi

sources=(
    "$here/harness.cpp"
    "$root/src/CellBuffer.cxx"
    "$root/src/ChangeHistory.cxx"
    "$root/src/UndoHistory.cxx"
    "$root/src/RunStyles.cxx"
    "$root/src/UniConversion.cxx"
)

if [ -f "$binary" ]; then
    newer="$(find "${sources[@]}" "$root/src" -newer "$binary" -print -quit)"
    if [ -z "$newer" ]; then
        echo "harness up to date"
        exit 0
    fi
fi

clang++ -std=c++20 -O1 -g \
    -I "$root/src" -I "$root/include" \
    "${sources[@]}" \
    -o "$binary"

echo "built $binary"
