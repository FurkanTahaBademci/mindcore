// Tema, ilk boyamadan önce uygulanır (yanıp sönme ve kayma olmasın). CSP gereği satır içi değil.
(function () {
  try {
    var t = localStorage.getItem("mindcore.theme");
    if (t !== "light" && t !== "dark") t = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    document.documentElement.dataset.theme = t;
    document.documentElement.style.colorScheme = t;
  } catch (e) {}
})();
