# Supabase setup (about 10 minutes)

The game works without this (offline wallet in the browser). Do these steps to move coins to a server.

1. Go to https://supabase.com, sign in and click **New project**. Pick a name, a database password (save it) and the region closest to your players. Wait until the project is ready.
2. Open **SQL Editor > New query**, paste the whole contents of `supabase/schema.sql`, and click **Run**. It should say "Success".
3. Open **Authentication** and find the sign-in settings (Providers / Sign In). Turn on **Allow anonymous sign-ins**. Players never see a login; each device just gets a private wallet.
4. Open **Project Settings > API**. Copy the **Project URL** and the **anon public** key.
5. Open `server.js` and paste them in:
   ```js
   const SUPABASE_URL = 'https://xxxx.supabase.co';
   const SUPABASE_ANON_KEY = 'eyJ...';
   ```
   Use only the anon key. Never put the service_role key in the game.
6. Run the game from a web server (for example `npx serve` in this folder) and test:
   - Earn coins in a local match: the coin chip should match the number in **Table Editor > wallets**.
   - Buy something in the shop: coins drop by the item price.
   - Play Online with 3 browsers or devices: each pays 25, and the winner receives 50.

## Things to know
- Free projects pause after a week with no activity. Open the dashboard and click Restore if that happens.
- Old offline coins are not moved to the server. Everyone starts at 0 on the server wallet.
- If you change a price in `coins.js`, change it in the `shop_items` insert in `schema.sql` too, then run that part again.
- To check a match: **Table Editor > matches** and **match_players** show who paid, what each player reported, and the result.
