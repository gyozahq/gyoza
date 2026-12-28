export type Theme = "system" | "light" | "dark"

/** Applies light, dark or the system choice, saves it and tells the settings screen. */
export function setTheme(value: Theme) {
  if (value === "system") localStorage.removeItem("theme")
  else localStorage.setItem("theme", value)
  const dark = value === "dark" || (value === "system" && matchMedia("(prefers-color-scheme: dark)").matches)
  document.documentElement.classList.toggle("dark", dark)
  dispatchEvent(new Event("themechange"))
}

/** Switches between light and dark from what is showing now. */
export function toggleTheme() {
  setTheme(document.documentElement.classList.contains("dark") ? "light" : "dark")
}
