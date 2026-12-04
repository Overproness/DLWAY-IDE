// A yes/no question to the person. In the app window the dialog plugin replaces `window.confirm` with a version that
// returns a promise (tauri-plugin-dialog's init script), and a promise is always truthy: `if (confirm(...))` went
// ahead whatever the answer was. Awaiting the result works for both the plugin's version and the browser's own.
export async function confirmed(message: string): Promise<boolean> {
    const answer = window.confirm(message) as unknown as boolean | Promise<boolean>;
    return Boolean(await answer);
}
