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
   send to a scorer is `https://<user>.github.io/<repo>/#s=<ID>`. Send the setup link only to scorers. The ID in it is
   also part of every view-only link, so the passcode is what protects scoring.

## View-only link

On the Results screen, "Get a view-only link" makes a link anyone can open with no passcode. It shows
results, season standings and stage averages, up to a minute and a half behind, and the script refuses any change from it. It leaves out
locations, nicknames, notes and matches or courses nobody has shot yet. Anyone it is forwarded to can see the same.
"Turn off this link and make a new one" ends the old link and leaves scorers signed in. Changing `PASSCODE` does not
end it. The code is `VIEW` in Script Properties; deleting that turns viewing off
within a minute, until a scorer next asks for a link.

Somebody with either link could be a nuisance: 20 wrong passcodes block new sign-ins for 10 minutes, and
flooding the script could slow or stop saving for a while. Scores wait safely on the device, and saving picks up when it stops.
A new deployment ends it for good.

## Changing the setup

Any signed-in scorer can edit or delete matches, rename shooters, edit courses and stages, and set how many lowest
matches are dropped. These need signal and go straight to the sheet, never through the queue. If somebody else changed the
same thing first, nothing is saved and the page says so. Renaming takes the scores along, and the script remembers the last
renames (`RENAMES` in Script Properties) so a device that was offline still saves to the right place. Before giving an old
name to a different match or shooter, get every device to "All saved": late scores under that name go to whoever has it now. Edits that would
leave scores without a stage are refused. A deleted match can only come back through File > Version history in the sheet.

## Upkeep

Updating: Deploy > Manage deployments > Edit > New version keeps the same links.
Locking every scorer out: change `PASSCODE` (this signs out every device within a minute; unsent scores
stay on it). Never go back to an old passcode, because old devices would work again.
`SECRET`, `MISSES` and `RENAMES` in Script Properties are made by the script; leave them alone. Killing a leaked link: first get every device to "All saved",
then archive the deployment and make a new one. Every scorer then needs the new setup link, and viewers a new view-only link. Lost device: change `PASSCODE`.

## Testing

`node dev/test.js` checks the sheet code. `node dev/serve.js` runs the page with made-up data at
`http://localhost:8123/#s=test`. The test passcode is in `dev/sample.json`. `/down` and `/up` switch the pretend signal off and on.
