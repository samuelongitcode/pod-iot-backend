#!/usr/bin/env bash
# Installs what this project needs on a fresh machine: Docker Engine + Compose v2 (+ buildx),
# git, curl, zip/unzip, openssl. Safe to run again: it skips what is already there.
#
#   Ubuntu / Debian / WSL (Ubuntu):  full install from the distribution's packages
#                                    (falls back to Docker's official apt repository when the
#                                    distribution has no Compose v2 package, e.g. Debian 12, Ubuntu 20.04)
#   Mac:                             installs Homebrew tools + Docker Desktop (needs Homebrew)
#
# On a machine with nothing yet (no git), download and run it in one line:
#   curl -fsSL https://raw.githubusercontent.com/samuelongitcode/pod-iot-backend/main/scripts/install-prereqs.sh | bash
#   wget -qO-  https://raw.githubusercontent.com/samuelongitcode/pod-iot-backend/main/scripts/install-prereqs.sh | bash
#
# Options:
#   --clone   also clone the project into ~/pod-iot-backend and run scripts/setup.sh
#   --check   only report what is missing, change nothing
set -euo pipefail

# Everything is inside main(), called on the last line: when the script is piped into bash
# (curl ... | bash), bash has then read it all before any command can swallow the rest from stdin.
main() {
REPO_URL="https://github.com/samuelongitcode/pod-iot-backend.git"
CLONE=0
CHECK=0
for a in "$@"; do
  case "$a" in
    --clone) CLONE=1 ;;
    --check) CHECK=1 ;;
    -h|--help) sed -n '2,20p' "$0" 2>/dev/null || true; exit 0 ;;
    *) echo "unknown option: $a (use --clone, --check)"; exit 2 ;;
  esac
done

if [[ -t 1 ]]; then G=$'\e[32m'; Y=$'\e[33m'; R=$'\e[31m'; B=$'\e[1m'; N=$'\e[0m'; else G= Y= R= B= N=; fi
step() { echo "${B}==> $*${N}"; }
ok()   { echo "  ${G}OK${N}   $*"; }
miss() { echo "  ${Y}--${N}   $*"; }
die()  { echo "  ${R}ERROR${N} $1"; [[ -n ${2:-} ]] && echo "        $2"; exit 1; }

SUDO=""
if [[ $(id -u) -ne 0 ]]; then
  command -v sudo >/dev/null 2>&1 || die "run this as root or install sudo"
  SUDO="sudo"
fi

have() { command -v "$1" >/dev/null 2>&1; }
compose_v2() { docker compose version >/dev/null 2>&1; }
is_wsl() { grep -qi microsoft /proc/version 2>/dev/null; }

report() {
  step "Checking this computer"
  local missing=0
  for t in git curl zip unzip openssl; do
    if have "$t"; then ok "$t"; else miss "$t missing"; missing=1; fi
  done
  if have docker; then ok "docker: $(docker --version 2>/dev/null | head -1)"; else miss "docker missing"; missing=1; fi
  if have docker && compose_v2; then ok "docker compose v2"; else miss "docker compose v2 missing"; missing=1; fi
  if have docker && docker info >/dev/null 2>&1; then ok "Docker is running and usable by $(id -un)"
  elif have docker; then miss "Docker is installed but not running, or $(id -un) may not use it yet"; missing=1; fi
  return $missing
}

# ---------------------------------------------------------------- Linux (apt)
apt_wait() {
  # unattended-upgrades often holds the apt lock for minutes on a fresh machine (and after WSL starts)
  local n=0
  while $SUDO fuser /var/lib/dpkg/lock-frontend /var/lib/apt/lists/lock /var/lib/dpkg/lock >/dev/null 2>&1; do
    [[ $n -eq 0 ]] && echo "  apt is busy (automatic updates); waiting for it to finish..."
    n=$((n + 1)); sleep 5
    [[ $n -gt 120 ]] && die "apt is still locked after 10 minutes" "try: sudo systemctl stop unattended-upgrades, then run this again"
  done
}

apt_install() {
  apt_wait
  DEBIAN_FRONTEND=noninteractive $SUDO apt-get install -y -q "$@"
}

docker_official_repo() {
  # Docker's own apt repository (docs.docker.com/engine/install): used only when the distribution
  # has no Compose v2 package.
  . /etc/os-release
  local distro="$ID"
  [[ $distro == ubuntu || $distro == debian ]] || distro="${ID_LIKE%% *}"
  [[ $distro == ubuntu || $distro == debian ]] || die "no Compose v2 package for $PRETTY_NAME" "install Docker by hand: https://docs.docker.com/engine/install/"
  local codename="${UBUNTU_CODENAME:-${VERSION_CODENAME:-}}"
  echo "  this distribution has no Compose v2 package: using Docker's official repository ($distro $codename)"
  apt_install ca-certificates curl gnupg
  $SUDO install -m 0755 -d /etc/apt/keyrings
  curl -fsSL "https://download.docker.com/linux/$distro/gpg" | $SUDO gpg --dearmor --yes -o /etc/apt/keyrings/docker.gpg
  $SUDO chmod a+r /etc/apt/keyrings/docker.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/$distro $codename stable" \
    | $SUDO tee /etc/apt/sources.list.d/docker.list >/dev/null
  apt_wait; $SUDO apt-get update -q
  # the distribution's docker.io conflicts with docker-ce
  $SUDO apt-get remove -y -q docker.io docker-compose docker-compose-v2 >/dev/null 2>&1 || true
  apt_install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
}

start_dockerd_plain() {
  # no systemd (WSL with systemd off, containers): init script if the package has one, else dockerd itself
  $SUDO service docker start >/dev/null 2>&1 \
    || $SUDO sh -c 'nohup dockerd >/var/log/dockerd.log 2>&1 &' 2>/dev/null || true
  local n=0
  until $SUDO docker info >/dev/null 2>&1; do n=$((n + 1)); [[ $n -gt 15 ]] && return 1; sleep 2; done
}

pkg_available() { apt-cache show "$1" >/dev/null 2>&1; }

install_linux_apt() {
  step "Installing tools (git, curl, zip, unzip, openssl)"
  apt_wait; $SUDO apt-get update -q
  apt_install git curl zip unzip openssl ca-certificates psmisc
  ok "tools installed"

  step "Installing Docker"
  if have docker && compose_v2; then
    ok "Docker and Compose v2 already installed ($(docker --version | head -1))"
  elif have docker && is_wsl && docker info --format '{{.OperatingSystem}}' 2>/dev/null | grep -qi 'docker desktop'; then
    ok "Docker Desktop for Windows is connected to this WSL: nothing to install"
  elif pkg_available docker-compose-v2; then
    apt_install docker.io docker-compose-v2
    pkg_available docker-buildx && apt_install docker-buildx || true
    ok "Docker installed from the distribution's packages"
  else
    docker_official_repo
    ok "Docker installed from Docker's repository"
  fi
  compose_v2 || die "docker compose v2 still missing" "see https://docs.docker.com/compose/install/linux/"

  step "Starting Docker"
  if [[ -S /var/run/docker.sock ]] && $SUDO docker info >/dev/null 2>&1; then
    ok "Docker is running"
  elif [[ $(ps -p 1 -o comm= 2>/dev/null) == systemd ]]; then
    $SUDO systemctl enable --now docker >/dev/null 2>&1 || $SUDO systemctl start docker
    ok "Docker service enabled and started"
  elif is_wsl; then
    # WSL without systemd: turn systemd on (needs one WSL restart), start Docker for now with the init script
    if ! grep -q '^systemd=true' /etc/wsl.conf 2>/dev/null; then
      printf '[boot]\nsystemd=true\n' | $SUDO tee -a /etc/wsl.conf >/dev/null
      echo "  ${Y}systemd was off in WSL: turned it on in /etc/wsl.conf.${N}"
      echo "  ${Y}Later, in Windows PowerShell run:  wsl --shutdown   (then Docker starts with Ubuntu by itself)${N}"
    fi
    start_dockerd_plain && ok "Docker started for this session" \
      || die "Docker could not start" "in Windows PowerShell run: wsl --shutdown, open Ubuntu again and run this script again"
  else
    start_dockerd_plain && ok "Docker started" || die "Docker could not start" "see /var/log/dockerd.log"
  fi

  if [[ $(id -u) -ne 0 ]] && ! id -nG | tr ' ' '\n' | grep -qx docker; then
    $SUDO usermod -aG docker "$(id -un)"
    NEED_RELOGIN=1
    ok "added $(id -un) to the docker group (works in a NEW terminal)"
  fi
}

# ---------------------------------------------------------------- Mac
install_mac() {
  have brew || die "Homebrew is needed on a Mac" \
    'install it first: /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"'
  step "Installing tools with Homebrew"
  for t in git zip unzip openssl; do have "$t" && ok "$t" || brew install "$t"; done
  step "Installing Docker Desktop"
  if have docker && compose_v2; then ok "Docker already installed"
  else brew install --cask docker; ok "Docker Desktop installed"; fi
  if ! docker info >/dev/null 2>&1; then
    open -a Docker || true
    echo "  ${Y}Docker Desktop is starting: accept its first-run questions and wait for 'Engine running'.${N}"
    local n=0
    until docker info >/dev/null 2>&1; do n=$((n + 1)); [[ $n -gt 60 ]] && die "Docker Desktop did not start in 5 minutes" "open Docker Desktop, then run this again"; sleep 5; done
  fi
  ok "Docker is running"
}

# ---------------------------------------------------------------- main
NEED_RELOGIN=0
TTY_IN=/dev/null
{ : </dev/tty; } 2>/dev/null && TTY_IN=/dev/tty
if [[ $CHECK -eq 1 ]]; then
  if report; then echo; echo "${G}Everything needed is installed.${N}"; else echo; echo "Run without --check to install what is missing."; fi
  exit 0
fi

case "$(uname -s)" in
  Darwin) install_mac ;;
  Linux)
    if have apt-get; then install_linux_apt
    else die "this script supports Ubuntu/Debian (and WSL) and Mac" \
      "other Linux: install git, curl and Docker Engine with Compose v2 from https://docs.docker.com/engine/install/"
    fi ;;
  MINGW*|MSYS*|CYGWIN*)
    die "this is Git Bash on Windows" \
      "in PowerShell run:  winget install Git.Git Docker.DockerDesktop   (or use WSL: wsl --install, then run this script inside Ubuntu)" ;;
  *) die "unsupported system: $(uname -s)" ;;
esac

step "Check"
$SUDO docker run --rm hello-world >/dev/null 2>&1 && ok "docker run hello-world works" || miss "hello-world did not run (no internet for Docker Hub?)"
docker --version | sed 's/^/  /'; docker compose version | sed 's/^/  /'; git --version | sed 's/^/  /'

if [[ $CLONE -eq 1 ]]; then
  step "Getting the project"
  if [[ -d $HOME/pod-iot-backend/.git ]]; then
    git -C "$HOME/pod-iot-backend" pull --ff-only && ok "updated ~/pod-iot-backend"
  else
    git clone "$REPO_URL" "$HOME/pod-iot-backend" && ok "cloned into ~/pod-iot-backend"
  fi
  cd "$HOME/pod-iot-backend"
  if [[ $NEED_RELOGIN -eq 1 ]]; then
    # the new docker group is not active in this shell yet: run setup through it
    sg docker -c "bash scripts/setup.sh" <"$TTY_IN"
  else
    bash scripts/setup.sh <"$TTY_IN"
  fi
fi

echo
echo "${G}${B}Done.${N}"
if [[ $NEED_RELOGIN -eq 1 ]]; then
  echo "Open a NEW terminal so 'docker' works without sudo."
fi
if [[ $CLONE -eq 0 ]]; then
  echo "Next:  git clone $REPO_URL ~/pod-iot-backend && cd ~/pod-iot-backend && bash scripts/setup.sh"
fi
}

main "$@"
