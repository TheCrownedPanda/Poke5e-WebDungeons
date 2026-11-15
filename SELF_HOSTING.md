# Running the Poke5e Table Companion at home

This guide takes a Windows 11 PC from nothing to a running campaign that everyone at the table can open on their phones over your home Wi-Fi. You don't need to know how to program. Each step says what to click or type.

> Everything runs on your PC. Nothing is sent to the internet, and nothing works outside your home network unless you set that up yourself (see "Playing away from home" at the end).

---

## 1. Install the three things it needs (once)

1. **Docker Desktop** — runs the database.
   Download from <https://www.docker.com/products/docker-desktop/> and install it. When it asks, allow **WSL 2**. Restart the PC when it tells you to.
   After the restart, open Docker Desktop once, accept its terms, and in **Settings → General** tick **"Start Docker Desktop when you sign in"**.
   *If Docker says virtualization is disabled, turn on "Virtualization" / "SVM" / "VT-x" in your PC's BIOS settings.*
2. **Node.js** (the "LTS" version) — runs the app's helper scripts.
   Download from <https://nodejs.org/> and install with the default options.
3. **pnpm** — open the **Start** menu, type `PowerShell`, open it, and run:
   ```
   corepack enable
   ```
   Close PowerShell.

## 2. Put the app on the PC

Copy the whole **PokeApp** folder to the PC (for example to `Documents\PokeApp`). It contains the `poke5e` folder with the app and **Start Table Companion.cmd**.

## 3. Start it

Double-click **Start Table Companion.cmd**.

The first time, it installs packages and builds the app; this takes several minutes. When it's done it prints something like:

```
✔ Table Companion is running.
  On this PC:        https://localhost/play
  Players (Wi-Fi):   https://192.168.2.52/play
```

The second address is the one your players use. Write it down.

*Windows may ask whether to allow Docker or Node.js on "private networks". Click **Allow**.*

If phones can't reach it, open PowerShell **as administrator** (right-click → Run as administrator) and run:

```
New-NetFirewallRule -DisplayName "Table Companion (web)" -Direction Inbound -Protocol TCP -LocalPort 80,443 -Profile Private -Action Allow
```

## 4. Create the DM account

1. On the PC, open **https://localhost/play** (accept the browser's certificate warning the first time, see step 6).
2. The very first account becomes the **Dungeon Master**. Pick a username and password.
3. Create your campaign.

**Forgot a password?** In **Campaign** (top bar) set a **master reset code**. Anyone with that code can reset any account's password from "Forgot password?" on the sign-in screen. As DM you can also press **Reset PW** next to any player.

## 5. Invite the players

1. Top bar → your campaign name → **New player code**.
2. Give each player the code (or **Copy link**). On their phone they open the players' address, tap **Have an invite code?**, enter it, and choose a username and password. Usernames ignore capital letters.
3. Each player names their trainer the first time they sign in.

## 6. Phones: the certificate warning (once per phone)

The app uses a secure (https) address so it works in every browser, including Chrome on Android. The certificate is made by your own PC, so the first time each phone shows a warning such as "Your connection is not private".

* **Chrome / Edge:** tap **Advanced** → **Proceed to 192.168.x.x (unsafe)**. It's your own PC, so this is fine.
* **Safari (iPhone):** tap **Show Details** → **visit this website**.
* If you'd rather not see the warning at all, use the plain address `http://192.168.x.x/play` in Brave or Firefox, or install the PC's certificate on the phone: it's in Docker volume `caddy_data`, file `pki/authorities/local/root.crt`.

## 7. Every game night

* If the PC was restarted, double-click **Start Table Companion.cmd** again (or set it to start by itself, below).
* Players open the address on their phones and sign in. Everything they and you change appears on everyone's screen within a second or two.

### Start it automatically when you sign in to Windows

Open PowerShell (normal, not admin) in the `PokeApp\poke5e` folder and run:

```
$a = New-ScheduledTaskAction -Execute (Get-Command node).Source -Argument "scripts\companion\start.mjs" -WorkingDirectory (Get-Location)
Register-ScheduledTask -TaskName "Table Companion start" -Action $a -Trigger (New-ScheduledTaskTrigger -AtLogOn) -Force
```

## 8. Backups

* **Every night at 3:30 AM** the PC saves a full database backup to `PokeApp\backups` and keeps the newest 30. (Scheduled task "Table Companion backup". It runs at the next chance if the PC was off.)
* **Any time, as DM:** Console → **Backup & Import** → **Export campaign** downloads one file with the whole campaign. Keep a copy somewhere safe (USB stick, cloud drive).

### Restoring

* **One campaign:** Console → **Backup & Import** → **Restore from backup…** and pick the exported file. It replaces that campaign's contents; players are reconnected by username.
* **The whole database** (all accounts and campaigns), in PowerShell in `PokeApp\poke5e`:
  ```
  node scripts\companion\restore-db.mjs ..\backups\table-companion-YYYY-MM-DD-HH-MM.dump
  ```
  Type `yes` to confirm.

## 9. Bringing in characters from Foundry VTT

You don't need Foundry running or a licence. Copy your Foundry **world folder** (the one with `world.json`, usually in `%LOCALAPPDATA%\FoundryVTT\Data\worlds\`) into `PokeApp`, then in PowerShell in `PokeApp\poke5e`:

```
node scripts\foundry-import\extract-world.mjs "..\<your world folder>" ..\foundry-export.json
```

Then Console → **Backup & Import** → **Import from Foundry** → pick `foundry-export.json`, assign each Foundry player to an app account, check Party/PC, and **Confirm import**. Details: `docs/FOUNDRY_IMPORT.md`.

## 10. Updating the app

After getting a newer copy of the `poke5e` folder, run **Start Table Companion.cmd** with a rebuild: in PowerShell in `PokeApp\poke5e`:

```
node scripts\companion\start.mjs --rebuild
```

Database changes are applied automatically when it starts.

## Playing away from home (optional)

The app is meant for your home Wi-Fi. If a friend ever needs to join from elsewhere, **don't open ports on your router**. Use a private network app instead:

* **Tailscale** (<https://tailscale.com>): install it on the PC and on the friend's phone, sign both into your Tailscale account, and the friend uses the PC's Tailscale address (100.x.x.x) instead of the 192.168 one.
* **Cloudflare Tunnel** is another option but needs a domain name.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| "Docker isn't running" | Open Docker Desktop, wait until it says *Engine running*, run the start file again. |
| A phone can't load the page | Same Wi-Fi as the PC? Try `http://` instead of `https://`. Add the firewall rule in step 3. |
| Chrome on Android says "This site can't be reached" | Use the **https** address and accept the warning (step 6). |
| "Can't reach the game server" after signing in | The database stopped: run the start file again. |
| Everything is gone after a crash | Restore the newest file from `PokeApp\backups` (step 8). |

---

*Unofficial, non-commercial fan project. Pokémon and Pokémon character names are trademarks of Nintendo, Game Freak and The Pokémon Company; Dungeons & Dragons is a trademark of Wizards of the Coast. See the Credits page in the app.*
