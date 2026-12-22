#!/bin/bash
# The e2e command of N24: 801 in the command's session, 802 leaves it, 803 is the command itself; it never ends by itself.
echo "command pid $$ session $(ps -o sid= -p $$)"
sleep 801 &
setsid sleep 802 &
exec sleep 803
