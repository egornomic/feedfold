export const profiles = ["main", "web", "server", "desktop", "packaging"].map(
    (name) => ({
        name,
        directory: name === "main" ? "." : `environments/${name}`,
        packageName: name === "main" ? "feedfold" : `feedfold-${name}`,
        electron: name === "desktop" || name === "packaging",
    }),
);

export function getProfile(name = "main") {
    const profile = profiles.find((item) => item.name === name);
    if (!profile) {
        throw new Error(
            `Choose a profile from ${profiles.map((item) => item.name).join(", ")}.`,
        );
    }
    return profile;
}
