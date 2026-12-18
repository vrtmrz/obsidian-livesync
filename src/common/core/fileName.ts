/** Split the final extension (including its dot), keeping parent folders and dotfiles intact. */
export function splitFileExtension(path: string) {
    const dot = path.lastIndexOf(".");
    const hasExtension = dot > path.lastIndexOf("/") + 1;
    return hasExtension ? { base: path.slice(0, dot), extension: path.slice(dot) } : { base: path, extension: "" };
}
