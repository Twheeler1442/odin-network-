// Small pieces every screen uses: lookups, icons, messages, dialogs, files.

export const $ = (id) => document.getElementById(id);
export const all = (selector, root = document) => [
  ...root.querySelectorAll(selector),
];

const paths = {
  network: "M12 2 3 7v10l9 5 9-5V7z M3 7l9 5 9-5M12 12v10",
  users:
    "M4 21v-3q0-5 6-5t6 5v3M10 3a4 4 0 1 0 .01 0M16 4q6 3 0 7M18 14q4 1 3 7",
  clock: "M3 11a9 9 0 1 1 2 7M3 5v6h5M12 7v6l4 2",
  help: "M12 3a9 9 0 1 0 .01 0M9.3 9.3q.4-2.5 2.9-2.5 2.7.1 2.7 2.4c0 2-2.9 2-2.9 4.3M12 17v.01",
  gear: "M9 2h6l1 3 3 1 2 4-2 2 2 3-2 4-3 0-1 3H9l-1-3H5l-2-4 2-3-2-2 2-4 3-1zM12 8a4 4 0 1 0 .01 0",
  plus: "M5 12h14M12 5v14",
  minus: "M5 12h14",
  focus: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
  clip: "M20 11 11 20a5.7 5.7 0 0 1-8-8l10-10a4 4 0 0 1 6 6L9 18a2 2 0 0 1-3-3l9-9",
  tune: "M3 7h5m4 0h9M3 17h10m4 0h4M8 4h4v6H8zM13 14h4v6h-4z",
  arrow: "M4 12h16m-6-6 6 6-6 6",
  pulse: "M2 12h5l3-9 4 18 3-9h5",
  close: "M5 5l14 14M5 19 19 5",
  Odin: "M12 2 21 7v10l-9 5-9-5V7z M12 6 17 12 12 18 7 12Z M12 2v4M12 18v4",
  Argus: "M2 12Q12 -3 22 12Q12 27 2 12M12 9a3 3 0 1 0 .01 0",
  Omnis: "M3 20h18M6 16v-5M12 16V4M18 16V8",
  Apollo: "M7 6l-6 6 6 6M17 6l6 6-6 6M14 3l-4 18",
  Daedalus: "M12 3 2 20l10-4 10 4z M12 3v13",
  Midas: "M3 18l7-8 4 4 7-9M14 5h7v7",
  Athena: "M12 2 22 8 12 14 2 8z M2 12l10 6 10-6M2 16l10 6 10-6",
  Echo: "M3 10v4M7 6v12M12 2v20M17 7v10M21 10v4",
  Nemesis: "M12 2 3 6v5q0 7 9 11 9-4 9-11V6zM8 12l3 3 5-6",
};
export const icon = (n) =>
  `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${paths[n] || paths.network}"/></svg>`;

/** Replace an element's content only when it changed, so focus and hover survive. */
const written = new WeakMap();
export function put(element, html) {
  if (written.get(element) === html) return;
  written.set(element, html);
  element.innerHTML = html;
}

let timer;
/** Show a short message. `undo` adds a button that takes the last step back. */
export function notify(message, undo) {
  const box = $("dialog").open ? $("notice") : $("toast");
  box.textContent = message;
  if (undo) {
    const b = document.createElement("button");
    b.textContent = "Undo";
    b.onclick = () => {
      box.hidden = true;
      undo();
    };
    box.append(" ", b);
  }
  box.hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => (box.hidden = true), undo ? 10000 : 6000);
}

export function modal(title, html) {
  $("title").textContent = title;
  $("notice").hidden = true;
  $("panel").innerHTML = html;
  $("panel").scrollTop = 0;
  if (!$("dialog").open) $("dialog").showModal();
}
export const closeModal = () => $("dialog").close();

/** Ask for a second click before something that cannot be undone. */
export function confirmed(button, question, fn) {
  const label = button.textContent;
  let armed;
  button.onclick = () => {
    if (armed) {
      clearTimeout(armed);
      return fn();
    }
    button.textContent = question;
    button.classList.add("danger");
    armed = setTimeout(() => {
      armed = 0;
      button.textContent = label;
      button.classList.remove("danger");
    }, 4000);
  };
}

export async function copy(text, button) {
  const label = button.textContent;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = "Copied";
  } catch {
    button.textContent = "Copy blocked";
  }
  setTimeout(() => (button.textContent = label), 1600);
}
export function download(name, text, type = "text/plain") {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** Text of a file. Excel still saves CSV as Windows-1252 or UTF-16 on many computers. */
export async function readText(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}
