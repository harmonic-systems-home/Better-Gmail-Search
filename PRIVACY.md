# Privacy

Fragment Search for Gmail reads the conversation list on mail.google.com,
in your own signed-in browser, so it can search it. That list includes the
names and addresses of the people in each conversation, the subject, the
preview text and the date. If you ask it to search message text too, it
also reads each conversation's messages, the same way Gmail shows them.

- The list and any message text stay in the memory of your Gmail tab.
  Closing or reloading the tab clears them.
- Nothing is saved to disk, synced, or sent to the developer or anyone else.
  The extension makes no network requests of its own. It only opens Gmail in
  a temporary background tab.
- The extension doesn't change, send or delete mail, and doesn't use
  analytics.

Permission: access to `mail.google.com`. The extension uses it to read the
conversation list there and to open the temporary Gmail tab.
