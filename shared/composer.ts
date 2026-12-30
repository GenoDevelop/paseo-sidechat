/** Keyboard policy shared by the composer and its regression tests. */
export function composerAction(event: { key: string; shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; isComposing?: boolean; keyCode?: number; repeat?: boolean }): "ignore" | "newline" | "send" | "steer" {
    if (event.key !== "Enter" || event.isComposing || event.keyCode === 229 || event.repeat) return "ignore";
    if (event.shiftKey) return "newline";
    return event.ctrlKey || event.metaKey ? "steer" : "send";
}
