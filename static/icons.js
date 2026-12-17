const paths = {
  warehouse: "M2 21V8l10-5 10 5v13H2zm4 0V10h12v11M7 14h10M7 17h10",
  grid: "M3 3h7v7H3zm11 0h7v7h-7zM3 14h7v7H3zm11 0h7v7h-7z",
  rotate:
    "M20 6v5h-5M4 18v-5h5M4 10a8 8 0 0 1 15-2l1 3M4 13l1 3a8 8 0 0 0 15-2",
  focus: "M9 3H3v6m12-6h6v6M3 15v6h6m12-6v6h-6M8 12h8m-4-4v8",
  truck:
    "M3 5h11v12H8m-4 0H2V5m12 4h4l4 5v3h-2m-4 0h-2M8 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0m12 0a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
  search: "M16 16l5 5M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0",
  desk: "M3 4h18v16H3zM3 9h18M10 9v11",
  history: "M3 11a9 9 0 1 1 2.7 7M3 4v7h6M12 7v5l3 2",
  box: "M3 7l9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5m-9 5v10M7 5l9 5",
  plus: "M12 5v14M5 12h14",
  check: "M4 12l5 5L20 6",
  edit: "M4 16L16 4q1-1 2 0l2 2q1 1 0 2L8 20l-5 1zM14 6l4 4",
  x: "M6 6l12 12M18 6L6 18",
  camera:
    "M4 7h3l2-3h6l2 3h3q2 0 2 2v9q0 2-2 2H4q-2 0-2-2V9q0-2 2-2M16 13a4 4 0 1 1-8 0 4 4 0 0 1 8 0",
  mic: "M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0zM5 10v2a7 7 0 0 0 14 0v-2m-7 9v3",
  clip: "M20 11V8a3 3 0 0 0-6 0v9a2 2 0 0 1-4 0V6a5 5 0 0 1 10 0v10a7 7 0 0 1-14 0V7",
  image:
    "M3 4h18v16H3zM3 17l5-5 4 4 4-6 5 6M10 9a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0",
  upload: "M12 15V3m-5 5l5-5 5 5M3 14v5q0 2 2 2h14q2 0 2-2v-5",
  download: "M12 3v12m-5-5 5 5 5-5M3 15v5h18v-5",
  play: "M6 3l14 9-14 9z",
  pause: "M8 5v14M16 5v14",
  user: "M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0M4 21a8 8 0 0 1 16 0",
  chat: "M5 3h14a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H9l-6 4v-5a3 3 0 0 1-1-2V6a3 3 0 0 1 3-3M7 9h10M7 13h6",
  file: "M5 2h10l5 5v15H5zM14 2v6h6M9 12h7M9 16h5",
  list: "M9 5h12M9 12h12M9 19h12M3 5h1M3 12h1M3 19h1",
  info: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M12 11v6m0-10v.5",
  help: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M9 9a3 3 0 1 1 5 2.2q-2 1.5-2 3M12 17v.25",
  alert: "M12 3L1.8 20h20.4zM12 9v4.5m0 3v.2",
  arrow: "M3 12h17m-6-6 6 6-6 6",
  send: "M3 3l18 9-18 9 3-9zm3 9h15",
  arrowR: "M9 5l7 7-7 7",
  down: "M6 9l6 6 6-6",
  up: "M6 15l6-6 6 6",
  undo: "M4 10h10a6 6 0 0 1 0 12M4 10l6-6M4 10l6 6",
  circle: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M7 12l3 3 7-7",
  pin: "M3 9V4h5m8 0h5v5m0 6v5h-5m-8 0H3v-5m4-3h10",
  school: "M2 9h20L12 2zM3 21h18M5 12v6m5-6v6m4-6v6m5-6v6",
  wave: "M3 10v4m4-9v14M12 3v18m5-14v10m4-7v4",
  trash: "M3 6h18M6 6l1 15h10l1-15M9 6V3h6v3m-5 4v7m4-7v7",
  refresh: "M20 10a8 8 0 1 0-1 7M20 4v6h-6",
  fullscreen: "M4 9V4h5m6 0h5v5M4 15v5h5m6 0h5v-5",
};
function icon(n, size = 18) {
  return (
    '<svg width="' +
    size +
    '" height="' +
    size +
    '" viewBox="0 0 24 24" aria-hidden="true" fill="' +
    (n === "play" ? "currentColor" : "none") +
    '" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="' +
    paths[n] +
    '"/></svg>'
  );
}
const drawings = {
  tomato:
    '<path fill="#f04f31" d="M7 15C9 8 17 9 21 11 34 7 39 19 34 29 29 39 12 39 7 28 5 24 5 19 7 15"/><path d="M13 16Q9 18 10 23" stroke="#ffae81" fill="none" stroke-width="3" stroke-linecap="round"/><path fill="#389849" d="M20 11q-1-3-1-7l4 1-1 5 10-1-7 4 4 4-8-2-6 4 2-5-9-1 8-2-2-4z"/>',
  eggs: '<ellipse cx="13" cy="22" rx="9" ry="12" transform="rotate(-19 13 22)" fill="#c8894f"/><ellipse cx="24" cy="17" rx="9" ry="12" transform="rotate(14 24 17)" fill="#eab879"/><ellipse cx="28" cy="26" rx="9" ry="12" transform="rotate(37 28 26)" fill="#f8d4a0"/><path d="M21 26q2-6 7-7" stroke="#ffebc8" stroke-width="3" fill="none" stroke-linecap="round"/>',
  greens:
    '<path d="M11 36Q-3 20 9 17Q0 7 15 9Q22-3 26 10Q39 3 35 17Q45 24 28 28L15 36" fill="#409746"/><path d="M12 37Q2 16 19 21Q16 6 27 13L25 19Q40 16 30 26Z" fill="#8ecf48"/><path d="M9 37L25 17M13 33L10 19M14 31L29 24" stroke="#d2ec95" stroke-width="3" stroke-linecap="round"/>',
  potato:
    '<path d="M14 8C27 2 42 17 30 25S4 28 5 20Q5 12 14 8" fill="#c68b4a"/><path d="M7 22C8 18 20 16 26 13C36 8 43 24 34 31S15 39 9 33C4 28 4 26 7 22" fill="#e4b261"/><path d="M11 24l1-1M16 30h1M25 21h1M29 28l1-1M12 14h1" stroke="#af743c" stroke-width="2.6" stroke-linecap="round"/>',
  noodles:
    '<path d="M7 28L31 6M10 31L34 9M13 34L36 12" stroke="#d59b47" stroke-width="4"/><path d="M6 26L30 5M10 30L34 8M14 34L38 12" stroke="#ffdf86" stroke-width="3"/><path d="M15 17L25 26" stroke="#e67636" stroke-width="8"/>',
  carrot:
    '<path d="M7 36L16 12Q26 6 31 19L9 37" fill="#fa8b35"/><path d="M24 14l-2-9m3 10 7-11m-4 12 10-7" stroke="#499447" stroke-width="4"/>',
  cucumber:
    '<path d="M7 28Q18 20 26 6Q32 1 36 8Q35 20 15 35Q7 39 7 28" fill="#267449"/><path d="M10 29Q24 18 30 8" stroke="#65b24a" stroke-width="3" fill="none"/><ellipse cx="12" cy="32" rx="6" ry="5" fill="#b8d883" stroke="#327646" stroke-width="2"/><circle cx="12" cy="32" r="2" fill="#f2f2c7"/>',
  milk: '<path d="M10 12L16 5H29L34 13V35L27 38H10Z" fill="#9dc9ed"/><path d="M10 13H26V38H10Z" fill="#e1f2fd" stroke="#98bcd8"/><path d="M10 13L16 5H30L26 13Z" fill="#4984be"/><path d="M10 30q4-4 8 0t8 0v8H10Z" fill="#3572ac"/><path d="M17 16q-8 10 1 10q7 0-1-10" fill="#569cd6"/><path d="M16 5V2H30V5" fill="#83badb"/>',
  rice: '<path fill="#cca97c" d="M13 5h17l-4 7q20 28-5 25Q-4 40 16 12z"/><rect x="12" y="20" width="18" height="10" rx="3" fill="#fff9ec"/>',
};
function art(k) {
  return (
    '<span class="art ' +
    k +
    '">' +
    (drawings[k]
      ? '<svg viewBox="0 0 42 42" width="34" height="34">' +
        drawings[k] +
        "</svg>"
      : icon("box", 24)) +
    "</span>"
  );
}
const chef =
  '<svg viewBox="0 0 46 46" width="38" height="38"><circle cx="23" cy="23" r="23" fill="#cee5dc"/><path fill="#2b6656" d="M6 46q17-26 34 0"/><rect x="13" y="11" width="20" height="24" rx="10" fill="#ecae7c"/><path d="M12 23q-8-17 11-17t10 18l-2-8-10-3-7 5" fill="#323e37"/><path d="M14 16Q4 6 17 6q5-9 11 0 14-1 4 10v2H14" fill="#fffef9"/><path d="M19 22v2m8-2v2m-7 4q3 3 6 0" stroke="#473e32" fill="none" stroke-width="1.7" stroke-linecap="round"/><path d="M15 35l8 5 8-5v11H15" fill="white"/></svg>';
