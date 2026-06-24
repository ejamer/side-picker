# Side Picker

Optimize faction assignments for board game nights. Players submit ranked preferences; the algorithm finds the assignment that maximizes group happiness.

---

## How It Works

### As the Organizer

**1. Set up factions**

Name your session, enter the game title, then add factions manually or load a preset (e.g. *Here I Stand* comes built in). Factions can also be saved as reusable presets for future sessions.

**2. Add players**

Enter each player's name. Each player gets a card where you can see and edit their preferences directly — useful if you're all in the same room.

**3. Choose an optimization goal**

- **Highest Group Score** — maximizes total happiness across all players
- **Minimize Unhappiness** — maximizes the worst player's score (fairness-first)

**4. Invite players remotely**

Click **Invite Players** to generate a shareable link. Send it to your players — each person opens the link, picks their name, ranks their preferences, and submits. Picks arrive automatically; when the last player submits, optimization runs and results appear.

**5. Save your session**

Use **Save Setup** to name and store the session. Saved sessions appear on the home screen and can be resumed later.

---

### As a Player

Open the invite link the organizer sent you. You'll see:

1. **Who are you?** — select your name from the roster
2. **Rank factions** — drag factions into *Preference Rank* (ordered, best first) or *Banned* (don't want). Anything left in *Available* is treated as neutral.
3. Toggle **Unranked Preferences** if you have preferred factions but don't care about their order.
4. Click **Submit Picks** — your preferences go directly to the organizer. You'll see a confirmation and can change your picks before the organizer's session closes.

---

## Optimization

The algorithm tries every valid assignment and scores each one using:

| Position | Points |
|----------|--------|
| 1st choice | 10 |
| 2nd choice | 7 |
| 3rd choice | 4 |
| 4th choice | 2 |
| 5th+ choice | 1 |
| Neutral | 0 |
| Banned (forced) | −1000 |

When there are ties at the top metric, it picks randomly among equally optimal assignments.

---

## Other Features

- **Randomize Choices** — randomly assigns preferences and bans for all unlocked players (useful for testing or chaotic game nights)
- **Lock** — exclude a player from randomization (e.g. a player with strong preferences)
- **Share Results** — generates a read-only link to the results screen you can send to players after optimization
- **Discord Integration** — paste a webhook URL and enable the toggle to post preferences and results to a Discord channel automatically
- **Manual fallback** — if live submission isn't available, players can copy a picks code from their invite page and send it back to the organizer, who pastes it into **Import Picks**

---

## Project Structure

```
side-picker/
  index.html          Single-page app shell and HTML templates
  style.css           All styles
  config.js           Supabase credentials (gitignored — see config.example.js)
  js/
    script.js         Entry point: organizer flow, global state, session CRUD, realtime
    optimization.js   Pure scoring + assignment engine (no DOM or state dependencies)
    dragdrop.js       Mouse and touch drag-and-drop for preference ranking lists
    guest.js          All guest/player mode flows (anon-closed, anon-open, verified)
    utils.js          DOM helpers, encoding, clipboard utilities
  supabase/
    functions/        Edge functions (OTP email sending)
```

The JS modules use native ES modules (`import`/`export`) — no build step required. `config.js` is loaded as a plain script so its globals (`SUPABASE_URL`, `SUPABASE_ANON_KEY`) are available before the module runs.

---

## Setup (Live Pick Collection)

Live pick collection requires a [Supabase](https://supabase.com) project (free tier is sufficient).

**1. Create the picks table** in your Supabase SQL editor:

```sql
create table picks (
  id uuid default gen_random_uuid() primary key,
  session_id text not null,
  player_name text not null,
  payload jsonb not null,
  submitted_at timestamptz default now(),
  unique (session_id, player_name)
);

alter table picks enable row level security;
create policy "anon insert" on picks for insert with check (true);
create policy "anon select" on picks for select using (true);
```

**2. Add your credentials** as GitHub repository secrets (`Settings → Secrets → Actions`):

| Secret | Where to find it |
|--------|-----------------|
| `SUPABASE_URL` | Project Settings → API → Project URL |
| `SUPABASE_ANON_KEY` | Project Settings → API → anon public key |

**3. Enable GitHub Pages via Actions** (`Settings → Pages → Source: GitHub Actions`).

Push to `main` — the deploy workflow injects the credentials and publishes the site. The credentials are never committed to the repository.

> **Running locally?** Copy `config.example.js` to `config.js` and fill in your credentials. `config.js` is gitignored.

---

## License

MIT © [ampercival](https://github.com/ampercival)
