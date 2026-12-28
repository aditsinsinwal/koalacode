/**
 * KC-130. Pure data. The dashboard's style sheet.
 *
 * Reads and writes: nothing. Text has a contrast of at least 4.5:1, and borders of controls and the focus
 * outline at least 3:1, in both colour schemes.
 */
export const STYLE_SHEET = `:root {
  color-scheme: light dark;
  --page: #fbfcf9;
  --panel: #eef2ea;
  --text: #1d241e;
  --quiet: #4d584f;
  --line: #75806f;
  --accent: #1f5f3d;
  --on-accent: #ffffff;
  --focus: #0b57d0;
}
@media (prefers-color-scheme: dark) {
  :root {
    --page: #141a16;
    --panel: #202822;
    --text: #e6ebe4;
    --quiet: #b3beb2;
    --line: #7f8c80;
    --accent: #9bd9b3;
    --on-accent: #10261a;
    --focus: #a8c7fa;
  }
}
* {
  box-sizing: border-box;
}
body {
  margin: 0;
  background: var(--page);
  color: var(--text);
  font: 1rem/1.5 system-ui, sans-serif;
}
header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem 1.5rem;
  padding: 0.75rem 1rem;
  border-bottom: 1px solid var(--line);
  background: var(--panel);
}
header p {
  margin: 0;
  overflow-wrap: anywhere;
}
header form {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem 0.75rem;
  color: var(--quiet);
}
@media (min-width: 48rem) {
  header form {
    margin-left: auto;
  }
}
nav ul {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem 1rem;
  margin: 0;
  padding: 0;
  list-style: none;
}
nav a {
  display: inline-block;
  padding: 0.25rem 0;
}
nav a[aria-current] {
  color: var(--text);
  font-weight: 700;
  text-decoration-thickness: 3px;
}
main {
  max-width: 70rem;
  margin: 0 auto;
  padding: 1rem;
}
h1 {
  font-size: 1.5rem;
  line-height: 1.25;
}
a {
  color: var(--accent);
}
code {
  font-family: ui-monospace, monospace;
  overflow-wrap: anywhere;
}
.skip {
  position: absolute;
  left: -100vw;
}
.skip:focus {
  position: static;
  display: inline-block;
  padding: 0.5rem 1rem;
}
.table {
  overflow-x: auto;
}
table {
  width: 100%;
  border-collapse: collapse;
}
th,
td {
  min-width: 6.5rem;
  padding: 0.5rem 0.75rem 0.5rem 0;
  border-bottom: 1px solid var(--line);
  overflow-wrap: anywhere;
  text-align: left;
  vertical-align: top;
}
thead th {
  color: var(--quiet);
}
td ul {
  margin: 0;
  padding: 0;
  list-style: none;
}
td form {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}
button {
  min-height: 2.25rem;
  padding: 0.25rem 0.75rem;
  border: 1px solid var(--line);
  border-radius: 0.25rem;
  background: var(--page);
  color: var(--text);
  font: inherit;
  cursor: pointer;
}
button.main {
  border-color: var(--accent);
  background: var(--accent);
  color: var(--on-accent);
}
:focus-visible {
  outline: 3px solid var(--focus);
  outline-offset: 2px;
}
.table:focus-visible {
  outline-offset: -3px;
}
`;
