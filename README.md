# EASy — your local clipboard vault

Text and screenshots stay in your browser. Unstarred clips expire after the selected retention period; stars keep a clip until you delete it.

## Install or update

For an existing installation loaded from this folder, open `chrome://extensions`, find EASy and click **Reload**. Then refresh the websites where you want to use it. Existing clips and settings stay in Chrome storage; do not remove the extension to update it.

For a new installation in Chrome, Edge or Brave:
1. Unzip `easy-extension.zip`.
2. Open `chrome://extensions` (or `edge://extensions`) and enable **Developer mode**.
3. Choose **Load unpacked** and select the `easy` folder containing `manifest.json`.
4. Pin EASy to the toolbar and refresh already-open websites.

## Choose when selection copies

The control at the top of the panel has three modes:

| Mode | What happens |
|---|---|
| Ask to copy | Selecting text shows a small **Copy** button. Highlighting alone leaves the clipboard and vault untouched. Recommended; default for new installs. |
| Do nothing | Selection has no side effect. Use Ctrl/Cmd+C to copy and save text to EASy. |
| Copy immediately | Selecting text on a page copies it automatically. Selections in text editors are skipped; Ctrl/Cmd+C still saves them. |

Existing installations keep the old automatic/manual preference and Enter setting. To try assisted selection, choose **Ask to copy**. **Pause** stops new text capture and native-copy history recording; your existing clips, paste shortcuts and manual screenshot actions remain available. Excluded sites retain their text/paste restrictions.

## Paste reliably

Click **Copy** on a saved clip, return to the destination and press **Ctrl/Cmd+V**. This uses the destination's own paste behavior and is the recommended route for Google Docs, custom editors, desktop apps, and images. Browser/OS clipboard permissions and destination restrictions still apply.

Optional shortcuts:

| Action | Shortcut |
|---|---|
| Choose a text clip in a supported browser field | Alt+V, then arrows and Enter or 1–8 |
| Paste latest text in an empty supported browser field | Enable **Enter to paste** in Settings, then press Enter |
| Capture a region | Alt+Shift+S, drag; Escape cancels |
| Capture the visible page area | Alt+Shift+A |
| Open the vault | Toolbar button or Alt+Shift+E |

Enter-to-paste is off for new installs. It only handles empty ordinary text fields and some contenteditable elements. It leaves nonempty, readonly, disabled and composing fields alone. Google Docs document pages use native paste instead. The latest clip means the most recently copied text; using an old clip in the picker does not silently make it latest. This is EASy's history, not a live read of the OS clipboard.

Change registered extension shortcuts at `chrome://extensions/shortcuts`. Alt+V is handled inside supported web fields rather than by the registered shortcut settings.

## Find, keep and manage clips

- Search text, clip names and page sources; filter Text, Screenshots or Starred.
- Star a clip to keep and name it. **Show full clip** reveals text that is visually truncated.
- Copy text or images, preview screenshots with keyboard-accessible controls, or download images.
- Settings choose 1 hour, 24 hours or 3 days for new unstarred clips. Existing expiry times are not retroactively changed.
- Delete a clip or confirm **Delete all unstarred clips**. Deletion cannot be undone.

## Privacy and limitations

- Data is stored in `chrome.storage.local`; this extension has no server or analytics.
- Recognized password/OTP/card fields and standalone Luhn-valid card selections are skipped. These are heuristics, not comprehensive sensitive-data detection; mixed text and screenshots can contain sensitive content.
- Default text exclusions include selected account and bank domains. Exclusions include subdomains and also disable EASy paste shortcuts there. Screenshots are explicit actions and do not use the text blocklist.
- Source page URLs and titles are stored with clips. Local browser storage is not an encrypted secret vault.
- Standalone 4–8 digit numbers receive a five-minute expiry when initially captured; expired unstarred items are hidden and excluded from paste immediately. Physical cleanup runs on use and periodically. The inherited star/unstar behavior can extend a code's retention, so avoid starring sensitive codes.
- It operates inside the browser, in the top frame only. Embedded editors, browser-internal pages and other restricted surfaces are not universally supported. Desktop copy monitoring and universal Enter-paste would require a separate desktop application.
- **Page** captures the visible viewport, not an entire scrolling page. Images are copied from the panel and pasted with Ctrl/Cmd+V.

## Verification

Run `node --test tests/interactions.test.cjs` with Node.js for the interaction regression suite. No production runtime dependencies are required. Browser-boundary tests do not replace live checks of clipboard permissions, Google Docs, screenshot capture, or different editors.
