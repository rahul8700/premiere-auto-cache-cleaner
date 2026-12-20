# Auto Cache Cleaner for Premiere Pro

A CEP panel for checking media cache size and triggering cleanup when a selected threshold is reached. The panel includes a usage meter, threshold controls and a notice after cleanup.

## Before installing

This is source for a Windows Premiere Pro CEP development environment. Use a test project and back up your work. Cleanup can permanently delete eligible cache files and Premiere may need to regenerate them. Do not point a cleaner at a project, source media or export folder.

## Setup

1. Close Premiere Pro. Review the extension manifest in CSXS and check that your host supports the declared CEP version.
2. In an environment configured for development extensions, run `.\install.ps1` from PowerShell. It copies the panel into the current user's Adobe CEP extensions directory. Existing installations are left in place.
3. Reopen Premiere and find **Auto Cache Cleaner** under Extensions. Check the displayed usage and threshold before enabling automatic actions. The default shown in the panel is 1 GB.

## Test without Premiere

Run `node tests/cache-engine.test.js` with Node.js. The test creates temporary sample directories and checks path restrictions, audio protection, thresholds and cooldown behavior. This does not exercise the Premiere UI.

The file-selection rules live in js/cache-engine.js. The host bridge is in host/index.jsx. Report issues with a synthetic directory layout and the expected decision. Omit actual filenames and project details.
