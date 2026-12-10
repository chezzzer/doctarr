// Copies text for the user. Browsers only offer the clipboard API on https and localhost,
// and a home server is usually neither, so there is an older way to fall back on.
export async function copy(text: string) {
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text)
  const field = document.createElement("textarea")
  field.value = text
  field.setAttribute("readonly", "")
  field.style.position = "fixed"
  field.style.opacity = "0"
  document.body.append(field)
  field.select()
  const copied = document.execCommand("copy")
  field.remove()
  if (!copied) throw new Error("Couldn't copy. Select the text and copy it by hand.")
}
