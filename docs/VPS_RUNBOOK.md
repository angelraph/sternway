# Running the night shift on the Contabo VPS

Your PC builds Sternway with Tirion. The VPS runs the 6-hour unattended nights, so a sleeping laptop can't break the run.

## 1. One-time server setup (Ubuntu 22.04/24.04)
```bash
sudo apt update && sudo apt install -y git curl build-essential tmux
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt install -y nodejs   # Node >= 22.18
sudo npm i -g @future-agi/omega
curl -fsSL https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh | sh                 # Tirion (Linux)
sudo timedatectl set-timezone Asia/Kolkata    # so log times match the event's IST deadlines
```

## 2. Credentials (never pasted into chat or committed)
- **GitHub:** a *fine-grained* token limited to the patient fork (contents, pull requests, issues: read/write) and to `angelraph/sternway` (contents: write, to push `runs/`). Store it in `~/sternway/.env` (`chmod 600`).
- **SonarQube Cloud:** a user token, in the same `.env`.
- **Model for Tirion:** a provider API key referenced from `~/.tirion/config/user-settings.toml` (Tirion's "Scripts and CI" setup: name the environment variable on the provider profile). A ChatGPT/Claude *plan* login is interactive; on a server, an API key is the reliable choice.
- Check: `tirion doctor` shows a provider that can send.

## 3. Get the code
```bash
git clone https://github.com/angelraph/sternway ~/sternway && cd ~/sternway && npm ci
cp .env.example .env && nano .env
npx sternway admit           # admit Tirion as an Omega code worker (recipe 53)
```

## 4. Start a night
```bash
tmux new -s night
cd ~/sternway && npx sternway night 2>&1 | tee -a runs/console.out
# detach: Ctrl-b then d. Close your SSH session; the night keeps running.
```
Do not attach to the session or type into it during the 6 hours. Any human input breaks "unattended".

## 5. Pull-the-plug test (record it for the demo)
```bash
tmux attach -t night      # watch until the log says Wright or the Tracer is mid-step
# kill it hard, from a second SSH window:
pkill -9 -f "sternway night"
cd ~/sternway && npx sternway night      # must log process.resumed fromStep=…
```

## 6. In the morning
```bash
cd ~/sternway && git add runs bench/results && git commit -m "runs: night of $(date +%F)" && git push
```
The push triggers the GitHub Pages workflow, which republishes the Night Console with the new night.

## Checklist
- [ ] `runs/<night>/night-shift.log`: first and last timestamps ≥ 6h apart, heartbeats in between, no manual lines.
- [ ] The VPS clock is synced (`timedatectl` shows `System clock synchronized: yes`).
- [ ] `.env` is in `.gitignore`; `git log -p | grep -iE "ghp_|github_pat_|sqp_|sk-"` returns nothing.
