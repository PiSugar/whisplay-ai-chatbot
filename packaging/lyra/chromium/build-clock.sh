#!/bin/sh
set -eu
src=$(dirname "$0")/clock.c
gcc -O2 -Wall -Werror -fPIC -c "$src" -o clock.o
gcc -O2 -Wall -Werror -fPIC -D_TIME_BITS=64 -D_FILE_OFFSET_BITS=64 -c "$src" -o time64.o
gcc -shared -Wl,-z,defs,-z,relro,-z,now -o whisplay-clock.so clock.o time64.o -ldl
