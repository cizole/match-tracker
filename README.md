# Match Tracker

A touch-friendly page for scoring matches into a Google Sheet. Free to run, no server.

- `index.html`, `sw.js`, `icon.png`: the page. It opens and scores with no signal. After changing the
  script in it, run `node dev/build.js`
- `apps-script/`: goes inside the sheet and reads and writes scores
- `dev/`: local testing with a made-up sheet

This repo holds no names, scores, passcodes or sheet links. Keep it that way: it is public.

## Connect it to a sheet

1. In the sheet: Extensions > Apps Script. Paste in `Code.gs` and replace `appsscript.json` (Project Settings > show manifest file).
2. Project Settings > Script Properties: add `PASSCODE`, 12 or more characters. Four random words
   is good: easy to type, hopeless to guess. Nothing works until it is set.
3. Deploy > New deployment > Web app. Execute as: Me. Who has access: Anyone. Approve the permission
   (this one spreadsheet only).
4. The deployment link looks like `https://script.google.com/macros/s/<ID>/exec`. The setup link to
   send to a scorer is `https://<user>.github.io/<repo>/#s=<ID>`. Keep both private.

Updating: Deploy > Manage deployments > Edit > New version keeps the same links.
Locking everyone out: change `PASSCODE` (this signs out every device; unsent scores
stay on it). Never go back to an old passcode, because old devices would work again.
`SECRET` and `MISSES` in Script Properties are made by the script; leave them alone. Killing a leaked link: first get every device to "All saved",
then archive the deployment and make a new one. Lost device: change `PASSCODE`.

## Testing

`node dev/test.js` checks the sheet code. `node dev/serve.js` runs the page with made-up data at
`http://localhost:8123/#s=test`. The test passcode is in `dev/sample.json`. `/down` and `/up` switch the pretend signal off and on.
