# My Pokémon Cards

A phone-friendly website for browsing my Pokémon card collection, with card values from **TCGplayer** and **Collectr**, a built-in card scanner, and an Android app for scanning cards with the phone camera.

**Site:** https://lethaljoker.github.io/PokemonCards/
**Add / edit cards:** https://lethaljoker.github.io/PokemonCards/admin.html
**Android app:** [`apk/PokemonCardsScanner.apk`](apk/PokemonCardsScanner.apk)

> This repository (`lethaljoker/PokemonCards`) now holds the collection that used to be in `legaljoker/Pokemoncards`. If you want to move the old GitHub repo itself (stars/issues/forks), use GitHub **Settings → General → Transfer ownership**. The files, history and photos are already copied here.

## Features
- **Gallery** that works on phones and computers; search by name, set, number, notes or condition.
- Tap a card to see it full screen, flip it to the **back**, swipe left/right for the next card.
- **Prices from TCGplayer and Collectr** on every card: market price, TCGplayer lowest listings by condition, links to both sites, and collection value totals. Sort the gallery by value.
- **Card condition** (Near Mint, Lightly Played, Moderately Played, Heavily Played, Damaged) is saved with each card and shown in the gallery and viewer.
- **Add cards from a phone or PC:**
  - **🎯 Point & scan** → opens the live rear camera with a card frame. It reads the **card number first** from the bottom corners, pops the number on screen quickly, then reads the whole card. **Auto-match** uses that number to fill in the **number**, **variant** (Holofoil, Reverse Holofoil, 1st Edition Holofoil, …), **set**, **rarity symbol** and **1st Edition** automatically. Tap the camera preview to refocus: on iPhone/Safari it focuses at the tapped spot; on Android Chrome/WebView it refocuses at the center of the frame and the marker shows that center. From the name alone, Auto-match only picks a number or variant when the match is unique; otherwise it asks you to enter the number or pick a variant. It freezes on a match and offers **Use this card**.
  - **📷 Take a photo** → photo fallback when live camera is not available.
  - **Card numbers** always use a slash where it belongs: `051/111`, `TG01/TG30`, `B/RGB`. Letters (`SH5`), single numbers (`5`), and letters with numbers (`SWSH262`) all work. Typing spaces or dashes (`51 111`, `4-102`) becomes a slash; a single number like `5` gets its set total from Auto-match (`5/127`). Typing a number runs Auto-match and the number leads the match, even if the name is wrong or blank.
  - **✨ Auto-match** can be run again after editing the name, number, set or variant. The variant dropdown lists the printings that exist for that card and set.
  - **📷 Back** → take a photo of the card back.
  - Pick the **condition** and save.
  - You can also upload **binder page photos** and cut them into separate cards, or choose photos from your gallery.
- **Edit cards**: rename, change set/variant/number/condition, add/replace front or back photos, delete cards, scan missing details or run **✨ Auto-match**.
- **Installable web app (PWA)**: on Android Chrome open the site → menu → **Add to Home screen**.
- **Android app** (`apk/PokemonCardsScanner.apk`): same pages bundled with native camera access and **in-app updates** (Settings → App update → Check for update).

## One-time setup
1. **Turn on the website:** repo **Settings → Pages → Build and deployment → Source: Deploy from a branch**, branch `main`, folder `/ (root)`, Save.
2. **Turn on the price updater:** repo **Settings → Actions → General → Workflow permissions** → **Read and write permissions** → Save. Then open **Actions → Update card prices → Run workflow** once. After that it runs every day and commits `data/prices.json`. (It only reads public TCGplayer and Collectr pages; no keys are needed.)
3. **Create a token** so the add page and the Android app can save: GitHub → Settings → Developer settings →
   [Fine-grained tokens](https://github.com/settings/personal-access-tokens/new) → Generate new token.
   - Repository access: *Only select repositories* → `PokemonCards`
   - Permissions → Repository permissions → **Contents: Read and write**
4. Open the add page (or app **Settings**), paste the token, tap **Save & test**. Do this once on each device.
   The token is stored only on that device. Anyone can view the site; only someone with the token can change it.

## Android app
1. Download [`apk/PokemonCardsScanner.apk`](apk/PokemonCardsScanner.apk) on the phone (or from `https://lethaljoker.github.io/PokemonCards/apk/PokemonCardsScanner.apk` after Pages is on) **once**.
2. Open the file and allow **Install unknown apps** for the browser when Android asks.
3. Open the app → **Settings** → paste the GitHub token → **Save & test**.
4. Future updates happen inside the app: **Settings → App update → Check for update → Update app**. The app downloads `apk/PokemonCardsScanner.apk` from this repo, checks `apk/version.json`, and opens Android's installer. Allow **Install unknown apps** for the app once if Android asks. The first build with this updater is version `1.1.0` (build 2), so install that APK once; after that, updates are in-app.
5. **Add cards** tab:
   - **🎯 Point & scan** → hold the card inside the frame. The card number pops up first, then the whole card is read and **Auto-match** fills the details. Tap the preview to refocus (at the center on Android; the marker shows the center). Check the name, number, variant, set, symbol and 1st Edition, then tap **Use this card**.
   - **📷 Take a photo** → photo fallback if you prefer not to use the live camera.
   - **📷 Back** → take a photo of the card back.
   - Choose the **condition**.
   - **💾 Save to my site**. New cards show up in the gallery.
   - The app needs internet to scan (it downloads the text reader), load photos, check updates and save to GitHub.

### Rebuild the APK
The app is a [Capacitor](https://capacitorjs.com/) wrapper around the website in this repo.
```bash
npm install          # once
npm run apk          # bump version, sync web files, build APK, copy APK and update apk/version.json
```
`npm run apk` does the full release step for in-app updates:
1. `scripts/bump-apk-version.mjs` raises `versionCode` by 1 and the patch `versionName` (for example `1.1.0` → `1.1.1`) in `android/app/build.gradle` and `package.json`.
2. `npm run sync:android` copies the website files into the app.
3. Gradle builds `android/app/build/outputs/apk/debug/app-debug.apk`.
4. `scripts/sync-apk.mjs` copies the APK to `apk/PokemonCardsScanner.apk` and rewrites `apk/version.json` with the same `versionCode`, `versionName`, `size`, `sha256` and time. It stops if `versionCode` did not go up, so the app always sees the update.

Needs JDK 21 and Android SDK platform 36. Commit the changed `build.gradle`, `package.json`, `apk/PokemonCardsScanner.apk` and `apk/version.json` after the build. You can also run the **Build Android APK** workflow on GitHub and download the artifact.

## How prices work
- `scripts/update-prices.mjs` looks up every card by name and number:
  - **TCGplayer** product details list every printing (1st Edition, Unlimited, Holofoil, Reverse Holofoil, …) and condition SKU. The script gets TCGplayer's market price for each SKU and falls back to the lowest live listing for that exact printing and condition when no market price exists.
  - **Collectr** public card page: Near Mint market price for each printing. The script picks the 1st Edition, Unlimited or other printing that matches the card, using the saved **variant**, **set** and 1st Edition flag first.
- Each price shows the printing it is for (for example `Unlimited Holofoil` or `1st Edition Holofoil`). Other printings' Near Mint prices are listed under the matched price. If a card is marked 1st Edition but only a non-1st price was found (or the other way round), the price card shows a warning.
- Old vintage sets where TCGplayer calls the standard printing `Holofoil` (for example Base Set) are labelled `Unlimited Holofoil`.
- Results are saved in `data/prices.json`, keyed by each card's id. The website and app only read that file, so no server or API keys are needed.
- Cards whose name/number is missing or does not match show **No price yet** with links to search TCGplayer/Collectr.
- Condition prices for other conditions use the same matched printing; if TCGplayer has no price for that condition, the app shows an estimate marked `estimate`. Always check the source links before buying or selling.

## How it's stored
- `data/cards.json` — the list of cards (name, set, number, variant, rarity, condition, firstEdition, notes, image paths, card number).
- `data/catalog.json` — compact Auto-match catalog built from Collectr's Pokémon set list (`https://app.getcollectr.com/sets/category/3`) and TCGdex English card lists. Rebuild it with `npm run catalog` when new sets come out.
- `data/prices.json` — latest TCGplayer/Collectr prices per card (generated by the price workflow).
- `images/cards/` — photos (resized to 1400px, plus a small thumbnail for the grid).
- `scripts/` — price updater, catalog builder (`build-catalog.mjs`) and web-copy script for the Android app.
- `android/` — Android app project (Capacitor).
- `apk/` — installable debug APK.

Every save is a normal commit in this repo, so you can undo mistakes from the GitHub history.
