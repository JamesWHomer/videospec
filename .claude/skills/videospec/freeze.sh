#!/bin/sh
# macOS and Linux: freezes these processes (one id each) and all they started, and says "held". Lets them go on when
# its input ends, which also happens when the app is gone, so nothing is ever left frozen.
trap '' INT TERM HUP
held=' '
while :; do # again until nothing new has started
  new=
  for p in $(ps -A -o pid= -o ppid= | awk -v roots="$*" '
    BEGIN { n = split(roots, r, " "); for (i = 1; i <= n; i++) tree[r[i]] = 1 }
    { of[$1] = $2; ids[++m] = $1 }
    END {
      do { more = 0; for (i = 1; i <= m; i++) if (!(ids[i] in tree) && (of[ids[i]] in tree)) { tree[ids[i]] = 1; more = 1 } } while (more)
      for (i = 1; i <= m; i++) if (ids[i] in tree) print ids[i]
    }'); do
    case "$held" in
      *" $p "*) ;;
      *) if kill -STOP "$p" 2>/dev/null; then held="$held$p "; new=1; fi ;;
    esac
  done
  [ -n "$new" ] || break
done
echo held
while read -r _; do :; done
kill -CONT $held 2>/dev/null
