// The theme a student picks in Perfil: "system" follows the device, "light" and "dark" stay put.
// It belongs to the device, like the sound setting, and every page applies it in its <head>.
const KEY = "encoder-theme";

export function getTheme() {
    try {
        const theme = localStorage.getItem(KEY);
        return theme === "light" || theme === "dark" ? theme : "system";
    } catch {
        return "system";
    }
}

export function setTheme(theme) {
    try {
        if (theme === "light" || theme === "dark") localStorage.setItem(KEY, theme);
        else localStorage.removeItem(KEY);
    } catch { /* storage off: the choice lasts until the page closes */ }
    if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
    else delete document.documentElement.dataset.theme;
}
