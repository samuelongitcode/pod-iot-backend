# Installing POD IoT (any computer)

Everything runs in Docker: PostgreSQL, the API, the alert worker and the device simulator.
Nothing else needs to be installed (no Node.js, no PostgreSQL, no Python).

## 1. Install Docker (once)

| Computer | What to install |
|---|---|
| **Windows 10/11** | [Docker Desktop](https://docs.docker.com/desktop/install/windows-install/). Accept "Use WSL 2", restart when asked, open Docker Desktop and wait for **Engine running**. |
| **Mac** (Intel or Apple silicon) | [Docker Desktop](https://docs.docker.com/desktop/install/mac-install/). Open it and wait for **Engine running**. |
| **Linux** (Ubuntu/Debian) and **WSL** | The prerequisites script below, or `curl -fsSL https://get.docker.com \| sudo sh` then `sudo usermod -aG docker $USER` and log out/in. |

Git is optional: you can download the code as a ZIP instead.

### A machine with nothing installed: `scripts/install-prereqs.sh`

Installs Docker Engine + Compose v2 (+ buildx), git, curl, zip/unzip and openssl; skips what is already there.
Ubuntu/Debian/WSL use the distribution's packages (Docker's official apt repository only where the distribution
has no Compose v2 package, e.g. Debian 12); it waits for automatic updates that hold the apt lock, turns on
systemd in WSL and adds you to the `docker` group. Mac: Homebrew + Docker Desktop.

```bash
# no git yet: download and run in one line (--clone also gets the code and runs setup.sh)
curl -fsSL https://raw.githubusercontent.com/samuelongitcode/pod-iot-backend/main/scripts/install-prereqs.sh | bash -s -- --clone
# already cloned
bash scripts/install-prereqs.sh            # --check only reports what is missing
```

## 2. Get the code

```bash
git clone https://github.com/samuelongitcode/pod-iot-backend.git
cd pod-iot-backend
```

Without Git: on the GitHub page click **Code → Download ZIP**, unzip it, and open a terminal in the folder.

## 3. Install and start (one command)

| Computer | Command |
|---|---|
| **Windows** | Double-click `scripts\setup.cmd`, or in PowerShell: `scripts\setup.cmd` |
| **Mac / Linux / WSL / Git Bash** | `bash scripts/setup.sh` |

The first run builds the images (it downloads about 1 GB and takes 3–10 minutes), then prints:

```
POD IoT is running.
  Dashboard        http://localhost:8780/admin
  API (Swagger)    http://localhost:8780/docs
  Device simulator http://localhost:8781
Logins (also saved in .setup-credentials):
  ADMIN     admin@example.com  <random password>
  OPERATOR  operator@example.com  <random password>
  VIEWER    viewer@example.com  <random password>
```

Open the dashboard and sign in with the ADMIN line.

## Windows with WSL (Ubuntu), step by step

1. **Docker**, one of:
   - **Docker Desktop** on Windows: Settings → Resources → **WSL integration** → turn on your Ubuntu → Apply.
     Nothing to install inside Ubuntu.
   - **Docker inside Ubuntu** (no Docker Desktop): `bash scripts/install-prereqs.sh` (see above) does all of this, or by hand
     from Ubuntu's own packages:
     ```bash
     sudo apt update
     sudo apt install -y docker.io docker-compose-v2 docker-buildx
     sudo systemctl enable --now docker   # if that says "System has not been booted with systemd": sudo service docker start
     sudo usermod -aG docker $USER        # then type exit, open Ubuntu again
     ```
     (The get.docker.com script also works but waits 20 s on WSL and prints nothing while it downloads:
     do not press Ctrl+C.)
   Check: `docker version` shows a *Server* part, and `docker compose version` works.
2. **Clone into your Linux home, not under `/mnt/c`** (Windows folders are much slower for Docker builds
   and break file permissions):
   ```bash
   cd ~
   git clone https://github.com/samuelongitcode/pod-iot-backend.git
   cd pod-iot-backend
   bash scripts/setup.sh --check
   bash scripts/setup.sh --demo-data
   ```
3. Open **http://localhost:8780/admin** in your Windows browser (WSL forwards localhost).
   The logins are printed at the end and saved in `~/pod-iot-backend/.setup-credentials` (`cat` it).
4. To see the folder in Windows Explorer: `explorer.exe .` inside `~/pod-iot-backend`.

## Options

| Windows (`scripts\setup.cmd …`) | Mac/Linux (`bash scripts/setup.sh …`) | What it does |
|---|---|---|
| `-Check` | `--check` | Only checks the computer (Docker, ports, disk). Changes nothing. Run it first. |
| `-DemoData` | `--demo-data` | After starting, loads demo data: 8 devices in every status, 24 h of readings, alerts. |
| `-Test` | `--test` | Runs the 113 automated tests (separate test database). |
| `-Reset` | `--reset` | Deletes this installation (containers, database, `.env`) and installs again. |
| `-AdminEmail you@x.com` | `ADMIN_EMAIL=you@x.com bash scripts/setup.sh` | Admin login (first run). |
| `-ApiPort 9000 -SimulatorPort 9001` | `API_PORT=9000 SIMULATOR_PORT=9001 bash scripts/setup.sh` | Other ports (first run). Busy ports are skipped automatically. |

Running the script again is safe: passwords and data are kept.
Stop: `docker compose down` · Start again: `docker compose up -d` · Logs: `docker compose logs -f api worker`.

## Demo from scratch (for a live presentation)

```bash
bash scripts/setup.sh --check                 # 1. the computer is ready
bash scripts/setup.sh --reset --demo-data     # 2. clean install + demo fleet  (Windows: scripts\setup.cmd -Reset -DemoData)
```

Then open, in this order: the **dashboard** (Overview → Devices → Alerts), **Swagger** at `/docs` (login →
Authorize → register a device → send telemetry), and the **simulator** (connect the new device, press Send once /
Breach / Invalid). Click-by-click steps (what to type, paste and expect): [DEMO.md](DEMO.md).

Do the first build **before** the presentation (or on good internet): later runs take seconds because Docker
keeps the images.

### Showing the installation itself, from an empty folder

**Before the presentation** (nobody watching), remove this installation and the code:

```bash
cd ~/pod-iot-backend && docker compose down -v --rmi local   # containers, database, project images
cd ~ && rm -rf ~/pod-iot-backend                             # the code
docker ps -a; ls ~                                           # check: no pod-iot containers, no folder
```

Docker and its base images (Node, PostgreSQL, Python) stay, so the live install takes about 2-4 minutes
instead of 10. Do one full practice run to know the time on your computer.

**During the presentation:**

```bash
git clone https://github.com/samuelongitcode/pod-iot-backend.git
cd pod-iot-backend
bash scripts/setup.sh --check       # checks Docker, ports and disk; changes nothing
bash scripts/setup.sh               # random secrets in .env, build, migrate + seed, start, prints the logins
bash scripts/setup.sh --demo-data   # optional: demo fleet, 24 h of readings, alerts
```

Then open http://localhost:8780/admin (dashboard), http://localhost:8781 (simulator), http://localhost:8780/docs (Swagger).

Points to mention while it builds: secrets are generated per installation (none in the code); everything runs
in Docker (PostgreSQL, API, alert worker, simulator); the migration runs first and the API starts only when the
database is ready; on a brand-new machine `scripts/install-prereqs.sh` installs Docker, git and zip first.
If anything goes wrong on the day: `bash scripts/setup.sh --reset` starts over in one command.

### After restarting the computer (WSL)

Open Ubuntu and run `docker ps`: the containers start by themselves (`restart: unless-stopped`).
If it says *Cannot connect to the Docker daemon*: `sudo systemctl start docker` (without systemd: `sudo service docker start`).

## When something goes wrong

The script stops with **ERROR** and a **Fix** line. The full Docker output is in `.setup.log`
(`.setup.log.services` for start-up problems).

| Message | Cause | Fix |
|---|---|---|
| `Docker is not installed` | – | Install Docker (step 1). |
| `Docker is installed but not running` / `error during connect` / `Cannot connect to the Docker daemon` | Docker Desktop is closed or still starting | Open Docker Desktop, wait for **Engine running**, run again. Linux: `sudo systemctl start docker`. |
| `this user may not use Docker` / `permission denied … docker.sock` | Linux user not in the docker group | `sudo usermod -aG docker $USER`, log out and in (or run with `sudo`). |
| `failed to solve: image "docker.io/library/pod-iot-backend:latest": already exists` | Older code built one image three times in parallel (Docker 29 / containerd image store) | `git pull`, then `bash scripts/setup.sh` again. |
| `migrate` exits 1 with `P1001: Can't reach database server at db:5432` | Database still starting (older versions checked it too early on the first start) | `git pull`, then `bash scripts/setup.sh` again (or just run it again). |
| `Docker Compose v2 is missing` / only `docker-compose` v1 | Old Docker | Update Docker Desktop · Linux: `sudo apt-get install docker-compose-plugin`. |
| `$'\r': command not found` / `pipefail: invalid option` / `this file has Windows line endings` | The scripts were saved with Windows line endings | Windows: use `scripts\setup.cmd`. Bash: `sed -i 's/\r$//' scripts/*.sh`. |
| `'bash' is not recognized` / `./scripts/setup.sh is not recognized` | Bash command typed in PowerShell/CMD | Use `scripts\setup.cmd`. |
| `running scripts is disabled on this system` | PowerShell execution policy | Use `scripts\setup.cmd` (it bypasses the policy for this script only). |
| `Permission denied` running `./scripts/setup.sh` | ZIP download lost the execute bit | Run it as `bash scripts/setup.sh`. |
| `port is already allocated` / `address already in use` | Another program uses 8780/8781 | `--reset`, then `API_PORT=9780 SIMULATOR_PORT=9781 bash scripts/setup.sh` (Windows: `-ApiPort 9780 -SimulatorPort 9781`). |
| `password authentication failed` / `database still exists, but .env is gone` | An earlier install's database has other passwords | `bash scripts/setup.sh --reset` (Windows: `-Reset`). |
| `no space left on device` | Disk (or Docker Desktop's disk) is full | `docker system prune -a`, or Docker Desktop → Settings → Resources → more disk. |
| `TLS handshake timeout` / `i/o timeout` / `ENOTFOUND` / `EAI_AGAIN` | No internet during the first build | Check network, proxy or VPN; run again. |
| `pull access denied for pod-iot-backend` | Very old Compose tried to download a local image | Update Docker Desktop / compose plugin (2.20+). |
| `exit code: 137` / `heap out of memory` | Too little memory for the build | Docker Desktop → Settings → Resources → Memory 2 GB or more. |
| `exec format error` | An image for another CPU was cached | `docker compose build --no-cache`, run again. |
| `WSL 2 installation is incomplete` (Windows) | WSL not installed | In PowerShell as administrator: `wsl --install`, restart. |
| Dashboard login fails | Wrong password | Use the ADMIN line from `.setup-credentials`. Lost it? `--reset` creates new logins. |

Still stuck: look at `.setup.log` and `.setup.log.services` (no passwords, but the start-up log may show demo device keys).
