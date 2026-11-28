# Better Gmail Search

Gmail's search matches whole words only. `smith` doesn't find mail from
`jsmith@example.com`, and wildcards like `*smith*` aren't supported. This
Chrome extension searches your recent mail by **any part** of a name,
address, subject or preview text.

In Gmail, click **Better search** (right of Gmail's search box), press
**⌥⇧F** (Option+Shift+F on a Mac, Alt+Shift+F elsewhere), or click the
toolbar button, then type. The toolbar button is under Chrome's puzzle-piece
menu until you pin it. To change the shortcut, go to
`chrome://extensions/shortcuts`.

| Type | Finds conversations with |
|---|---|
| `smith` | any part of a word: jsmith@example.com, Smithers |
| `john harbor` | both (AND is the default; `AND` also works) |
| `john OR ann` | either |
| `-spam` or `NOT spam` | not that |
| `"don"` | the whole word only: Don, not London |
| `"harbor view"` | that exact phrase |
| `(hawaii OR fiji) -newsletter` | groups, with brackets |

`AND`, `OR` and `NOT` only count as operators in capitals, as in Gmail.

The first time, it reads the past 30 days of conversations, which takes about
20 seconds for ~1,700 conversations. A progress bar shows how far it has got,
and results appear while it reads. Use the arrow keys and Enter to open a
result, or ⌘-click to open it in a new tab. Esc closes the panel. Later opens
pick up only the new mail. You can switch the range to 7 days, 90 days or a
year.

**Message text.** Click **Also search message text (slow)** to search the
full text of each conversation too, including everyone it was sent or copied
to. It opens the conversations one by one in the background tab, about one a
second, so a month of mail (~1,700 conversations) takes about 30 minutes. A
progress bar shows how far it has got and how long is left, and you can keep
searching while it reads; matches found only in the text show the words
around them, in italics. **Stop** pauses it and the button then reads the
rest.

## How it works

There's no Google Cloud project, API key or extra sign-in. The extension
reads Gmail's own page, the same way you see it:

1. `background.js` opens Gmail on the search `newer_than:30d` in a
   **background tab** next to yours. Your tab stays in front.
2. `scan-tab.js` runs in that tab. It reads each page of 50 conversations:
   who's in each conversation (names and full addresses), the subject, the
   preview text and the date. Then it moves to the next page, the same as
   clicking Gmail's "Older" arrow. Each page goes back to your tab, and the
   reading tab closes when it's done.
3. `panel.js` keeps the list in memory and filters it as you type
   (`match.js`: the search operators above, ignoring case and accents).
4. For message text, the background tab opens each conversation the normal
   way, the same as clicking it, and `bodies.js` reads its messages. The
   panel asks for one conversation at a time, at most one a second.

Nothing is written to disk or sent anywhere. Reloading Gmail forgets the
list and the message text.

**Why so slow for message text:** Gmail's print view gives a conversation's
text much faster, but asking for it about 11 times a second got the account
an "Unusual Usage - Account Temporarily Locked" answer after a few hundred
conversations (2026-11-27). Normal Gmail kept working. Reading at the pace of
a person clicking through mail avoids that.

**Why a tab and not a hidden frame:** Gmail loads fine in a hidden iframe,
but then it writes its location to the top window, so your own view jumps to
the search. This was tested on 2026-11-27.

**What it searches:** until you add message text, only what Gmail's list
shows: the people in each conversation (mostly whoever sent a message in
it), the subject and the preview text. With message text, also every
message's text and its To and Cc lists. Attachments and labels aren't
searched.

## Fragile parts

`gmail-list.js` and `bodies.js` depend on Gmail's markup (`tr.zA`,
`span[email]`, `data-legacy-thread-id`, `div.a3s`, …), which Google changes
without notice. When searches start failing or a scan says "Gmail stopped
answering", check those selectors first. They're listed at the top of each
file.

## Development

- **Load it:** `chrome://extensions` → Developer mode → **Load unpacked** →
  this folder. After a change, click the reload icon on the card and reload
  Gmail.
- **Tests:** `npm test` (the matching logic).
- **Store zip:** `npm run zip` writes `dist/better-gmail-search.zip`.

Status: prototype, 0.1.0. MIT licensed (see [LICENSE](LICENSE)). See [PRIVACY.md](PRIVACY.md) for the store
privacy statement.
