#!/bin/bash
# The app of N24: sleep 901 in its own session, sleep 902 after a double fork, the server in its own session after a fork.
setsid sleep 901 &
( setsid bash -c 'sleep 902 & disown' & )
( setsid node scratch-assets/server.cjs & )
exec sleep 903
