# Wynstan Expense Claims (Android web app)

Rebuild of `expense_claim_builder.html` as an installable Progressive Web App.

## What it does
- **Snap receipt** opens the phone camera; the photo is shrunk, stored on the phone and read automatically.
- Receipts go into the **current claim**, which is saved on the phone (IndexedDB) between sessions — add receipts across days or weeks.
- Reading: free on-device OCR (Tesseract; text PDFs are read directly) or, optionally, Claude (`claude-opus-5-5`, your own API key, low effort with server-side refusal fallback).
- Auto category (Fuel, Parking, Tolls, Meals, Accommodation, Taxi, Car hire, Flights, Supplies), breakfast/lunch/dinner from the receipt time, duplicate warning, "to check" counter.
- **Share claim pack**: one PDF with the Staff Cash Reimbursement Form (Wynstan header/footer, your details, saved signature, lines in date order) followed by every receipt with a caption. Uses the Android share sheet (Outlook, Teams, OneDrive…).
- **Mark submitted** archives the claim to History (reopen any time) and starts a new one.
- Installed app appears in Android's **Share** menu, so emailed PDF/image receipts can be sent straight into the current claim.
- Works offline after first load. Backup/restore to a JSON file.

## Files
`index.html`, `app.js` (all logic), `sw.js` (offline cache + share target), `manifest.webmanifest`, `icons/`, `form_header.jpg` / `form_footer.jpg` (form letterhead).

## Running locally
`python -m http.server 8891 --directory expense_app` then open http://localhost:8891 (service workers work on localhost).

## Putting it on the phone
It must be served over **HTTPS** to install. Any static host works (GitHub Pages, Netlify, Azure Static Web Apps). Upload this folder as-is, open the URL in Chrome on Android, then ⋮ → **Install app** / **Add to Home screen**.

When you change files, bump `VERSION` in `sw.js` so phones pick up the update.
