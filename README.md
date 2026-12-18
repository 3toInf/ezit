# <img src="./public/mark.svg" width="32" height="32" alt=""> ezit · GitHub Live Folders

**English** · [简体中文](./README.zh-CN.md)

ezit is a browser extension that organizes open GitHub pull requests (PRs) into **Chrome tab groups** and **Vivaldi tab stacks**. Each folder has its own filters and refresh schedule. ezit syncs in the background using your existing GitHub.com session.

Keep your own PRs in **My Pull Requests** and incoming review requests in **Needs Review**. Each match gets a local placeholder that loads GitHub when its tab becomes active. If a PR stops matching, ezit leaves the opened page intact so you can finish a draft review.

[Install](#install) · [Create a folder](#create-a-folder) · [Manage tabs](#manage-tabs) · [Privacy](#privacy) · [Troubleshooting](#troubleshooting) · [Development](#development)

## Install

### 1. Build the extension

Use Git, Node.js 24 and npm. Run these commands in a terminal.

```sh
git clone https://github.com/3toInf/ezit.git
cd ezit
npm ci
npm run build
```

The build creates `.output/chrome-mv3/`. If you already have a packaged extension ZIP, extract it and use the directory containing `manifest.json` in the next step.

### 2. Load it in your browser

| Desktop browser | Extensions page        | Tab behavior                                                                                               |
| --------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------- |
| Chrome 120+     | `chrome://extensions`  | A group can contain just one tab.                                                                          |
| Vivaldi 8.3+    | `vivaldi://extensions` | Enable [Tab Stacking](https://help.vivaldi.com/desktop/tabs/tab-stacks/). A stack needs at least two tabs. |

1. Open the extensions page, enable **Developer mode** and select **Load unpacked**.
2. Select `.output/chrome-mv3/`. To show hidden folders, press **Ctrl+H** on Linux or **Cmd+Shift+.** on macOS.
3. [Sign in to GitHub](https://github.com/login) in the same browser profile and open ezit from the extensions menu.

### Upgrade

Update the files in the same directory and click **Reload** on the extension card. Keeping the extension ID preserves your settings. Uninstalling clears local data. When upgrading from v0.1, ezit associates the existing folders with the original GitHub username and removes the old session token.

## Create a folder

The popup currently uses Simplified Chinese. The labels below match the buttons in the extension.

1. Click **新建目录** (New folder) and choose a template.
2. For a first folder, try **Needs Review**. Under **仓库** (Repositories), select a project or type its full `owner/repo` name. Click **完成** (Done).
3. Click **预览数量** (Preview count). Each visible match uses one tab, so narrow the scope if the count is high.
4. Click **保存目录** (Save folder). You can close the popup while ezit syncs.

| Template            | Open PRs it includes                                                                                       |
| ------------------- | ---------------------------------------------------------------------------------------------------------- |
| Pull Requests       | PRs you opened or PRs awaiting your direct review                                                          |
| My Pull Requests    | PRs you opened                                                                                             |
| Needs Review        | PRs awaiting your review as an individual                                                                  |
| Team Review         | PRs awaiting review by one of your teams                                                                   |
| 自定义目录 (Custom) | PRs matching the relationships you choose, including assignments, mentions, past reviews and participation |

### Filters and refresh

- **Choose what to include.** A PR must match at least one selected relationship. By default, ezit includes drafts and excludes archived repositories.
- **Set the scope.** Search for or enter one or more organizations and repositories. When you set both filters, PRs must satisfy both. Leave both blank to search all accessible projects.
- **Compare counts.** A PR can appear in several folders, once per folder. The preview counts all matches. The group title excludes hidden PRs.
- **Choose a sort order.** Sort by last update, creation date or repository. If GitHub omits update times, ezit interleaves results by their rank in each search. The combined order can differ from a chronological sort.
- **Set the refresh interval.** Choose 1, 3, 5, 10, 15, 30 or 60 minutes. The default is 3 minutes. Once a minute, ezit checks which folders are due. Sync may be delayed while the browser sleeps.

## Manage tabs

Use **更多操作** (More actions) on a folder to sync, pause, resume, restore hidden PRs or delete the folder.

| Action                                     | What happens                                                                                                                       |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| Close a PR tab or move it out of its group | The PR stays hidden until it stops matching and later matches again. Choose **恢复隐藏** (Restore hidden) to bring it back sooner. |
| Close the group or its last tab            | Sync pauses for that folder. Choose **恢复** (Resume) to restart it.                                                               |
| Delete a folder                            | ezit removes unused placeholders and leaves opened pages available outside the group.                                              |

Each folder stays in one regular browser window and works with horizontal or vertical tabs. Rename or recolor it in ezit so the extension can recognize it after a restart. ezit uses the saved group name together with placeholder identifiers or matching PR URLs. It recovers standalone tabs only from its own placeholders.

### Why does an empty Vivaldi folder have two tabs?

Vivaldi needs two tabs to keep a stack. ezit uses local pages to keep enabled folders visible through syncs and restarts. The number in the stack name counts visible PRs only.

| Visible PRs | Example stack name | Tabs in Vivaldi                                                                      |
| ----------- | ------------------ | ------------------------------------------------------------------------------------ |
| 0           | Needs Review (0)   | Folder overview and a page explaining whether no PRs match or all matches are hidden |
| 1           | Needs Review (1)   | PR and folder overview                                                               |
| 2 or more   | Needs Review (2)   | One tab per visible PR                                                               |

The overview shows the folder name, visible and hidden PR counts, and the last successful sync. Both local pages use cached data. If you close one, ezit restores it while the folder still needs it. To stop syncing, close the whole stack or choose **暂停** (Pause).

Chrome keeps one local page in an empty group and one tab per visible PR otherwise.

## Privacy

The only site permission is `https://github.com/*`. ezit fetches and parses GitHub pages directly. Your browser handles authentication, so you do not need a personal access token. ezit does not read or store cookie values. It has no separate backend and runs no remote code.

| Permission  | Purpose                                                                                                                                                    |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tabGroups` | Manage native tab groups and stacks                                                                                                                        |
| `alarms`    | Schedule background refreshes                                                                                                                              |
| `storage`   | Keep account names, folder settings, hidden PRs and cached PR metadata locally. Keep the active account, retry timing and tab mappings in session storage. |

Signing out pauses sync and leaves the local cache in place. When you switch GitHub accounts, ezit keeps each account’s folders and hidden PRs separate. Switching back resumes enabled folders.

Browser history, sync and sharing can expose PR titles or URLs. Keep groups containing private PRs unshared.

## Troubleshooting

| Symptom                                  | What to try                                                                                                                                                                                                       |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ezit cannot detect your account          | Check your GitHub login, site access for `github.com` and browser cookie settings. Click **重新检测** (Check again).                                                                                              |
| A repository is missing from suggestions | Suggestions come from GitHub settings, existing folders and one page of search results. Check organization access and single sign-on (SSO), then enter the full `owner/repo` manually.                            |
| Vivaldi reports `No group with id`       | Update in place, reload the extension and choose **更多操作 → 同步** (Sync) or **恢复** (Resume). Check that [Vivaldi 8.3 or later](https://vivaldi.com/changelog-vivaldi-browser-8-3/) has Tab Stacking enabled. |
| Sync keeps the previous results          | Check the folder warning. Narrow searches over 1,000 results, resolve SSO prompts or wait for rate limits to expire. Inconsistent pages or a GitHub layout change can also interrupt sync.                        |

## Development

Run these commands from the repository root after installing dependencies with `npm ci`.

| Command             | Purpose                                               |
| ------------------- | ----------------------------------------------------- |
| `npm run dev`       | Start WXT in development mode                         |
| `npm run typecheck` | Generate WXT types and run TypeScript checks          |
| `npm test`          | Run unit tests                                        |
| `npm run build`     | Build the unpacked extension in `.output/chrome-mv3/` |
| `npm run zip`       | Build and package a ZIP in `.output/`                 |

### Browser tests

```sh
npx playwright install chromium
npm run test:browser

# Alternatively, use a local Chrome that supports loading extensions via CDP
EZIT_CHROME=1 npm run test:browser

# Optional network check against public GitHub pages using local Chrome
npm run test:live
```

Browser tests use temporary profiles and simulated GitHub pages to exercise the popup, tabs, scheduling and storage. The live check uses a fresh, signed-out profile to verify account detection and the public PR search format.

For a manual check, compare [your PRs](https://github.com/pulls/created) and [review requests](https://github.com/pulls/review-requested) with the matching folders. Test direct and team reviews separately, then check private repositories, account switching and draft preservation.
