import { Dropbox } from "dropbox";

type AvatarValue = string | { url?: string | null } | null | undefined;

async function loadImageAsBase64(source: AvatarValue): Promise<string | null> {
    const value = typeof source === "string" ? source.trim() : source?.url?.trim() ?? "";
    if (!value) return null;

    let url = value;
    const isRemote = /^https?:\/\//i.test(value) || value.startsWith("data:");
    const isLocalAsset = value.startsWith("/assets/");

    if (!isRemote && !isLocalAsset) {
        const path = value.startsWith("/") ? value : `/${value}`;
        const tokenResponse = await fetch("/api/dropbox/token");
        if (!tokenResponse.ok) return null;
        const { access_token: accessToken } = await tokenResponse.json();
        if (!accessToken) return null;
        const dbx = new Dropbox({ accessToken, fetch: window.fetch.bind(window) as any });
        const temporaryLink = await dbx.filesGetTemporaryLink({ path });
        url = temporaryLink.result.link;
    }

    const response = await fetch(url);
    if (!response.ok) return null;
    const blob = await response.blob();
    return await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(String(reader.result));
        reader.onerror = reject;
        reader.readAsDataURL(blob);
    });
}

export async function getReportImageBase64(avatar: AvatarValue, placeholder = "/assets/logo.png") {
    try {
        const avatarImage = await loadImageAsBase64(avatar);
        if (avatarImage) return avatarImage;
    } catch {
        // Use the school logo when a profile picture is missing or cannot load.
    }

    try {
        return await loadImageAsBase64(placeholder);
    } catch {
        return null;
    }
}
