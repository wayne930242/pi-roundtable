# The runner image: where multi-user conversations' bash, read, edit and write run. It holds no
# credential and reaches no network; each conversation gets its own uid and a private workspace.
# Nothing is published: a host builds it once from the installed package's root, for example
#   docker build -t pi-roundtable-runner -f node_modules/pi-roundtable/runner/Dockerfile node_modules/pi-roundtable
# and runs it with
#   --network none --cap-drop ALL
#   --cap-add CHOWN --cap-add DAC_OVERRIDE --cap-add FOWNER --cap-add SETUID --cap-add SETGID --cap-add KILL
#   --security-opt no-new-privileges --read-only
#   --tmpfs /tmp:mode=0755 --ipc none --tmpfs /run/roundtable-runner:mode=0700
#   --volume <workspaces>:/roundtable-runner/ws --memory 1g --cpus 1 --pids-limit 256
# /tmp is root's and --ipc none leaves no /dev/shm, so no directory is writable by every uid
# (each conversation's TMPDIR is its own); the server makes /dev/mqueue root's at start, and
# makes /tmp and /dev/shm root's too when a container is run without these two flags.
# A sidecar mounts a directory owned by the bot's account (mode 0700) at /run/roundtable-runner
# instead of the tmpfs, and the bot reaches runner.sock with the token beside it.
FROM oven/bun:1.4.4-slim

# Tools a conversation can use without a network: shells and text tools, git and jq, and Python
# with common data and office packages (pandas brings scipy and sympy along). More go here, since
# nothing can be installed at run time. tini reaps orphaned processes (see the entrypoint).
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
    bash dash coreutils findutils grep sed gawk diffutils util-linux procps \
    git jq file less zip unzip xz-utils bzip2 \
    python3 python3-numpy python3-pandas python3-openpyxl python3-matplotlib \
    python3-docx python3-pil \
    fonts-noto-cjk tini \
 && rm -rf /var/lib/apt/lists/* \
 && printf '\nfont.sans-serif: Noto Sans CJK TC, Noto Sans CJK JP, DejaVu Sans\n' >> /etc/matplotlibrc

# The server runs from its source with the image's Bun; runner/Dockerfile.dockerignore keeps the
# build context to these files.
COPY src/core/runner/protocol.ts /opt/roundtable-runner/src/core/runner/protocol.ts
COPY src/runner-server/ /opt/roundtable-runner/src/runner-server/
RUN printf '#!/bin/sh\nexec bun /opt/roundtable-runner/src/runner-server/main.ts "$@"\n' \
      > /usr/local/bin/roundtable-runner \
 && chmod 0755 /usr/local/bin/roundtable-runner \
 && chmod -R a=rX,u+w /opt/roundtable-runner \
 && mkdir -p /roundtable-runner/ws /run/roundtable-runner \
 && chmod 0711 /roundtable-runner/ws \
 && chmod 0700 /run/roundtable-runner

# tini as PID 1 reaps what the runner kills after each call; without it the killed background
# processes stay as zombies and use up the container's process limit.
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/roundtable-runner"]
CMD ["serve"]
