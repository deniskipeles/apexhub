/** @type {import("../apexkit").FileMetadata} */
export const __fileMetadata__ = {
  "id": 187,
  "name": "api-downloads-hf",
  "extension": "js",
  "target_collection": null,
  "type": "webhook",
  "path": "./webhooks/",
  "trigger_type": "manual",
  "active": true,
  "visibility": "private"
};

import { Hono } from "https://esm.sh/hono";

const app = new Hono();

// Configuration
const DEFAULT_REPO = "kipeles/apexkit-releases";
const REPO_TYPE = "datasets"; // "datasets" or "models"
const CACHE_TTL_SECONDS = 600; // Cache for 10 minutes

/**
 * Fetch and cache raw file tree from Hugging Face API
 */
async function getHfTree() {
    const repo = (await $env.get("HF_REPO")) || DEFAULT_REPO;
    const cacheKey = `hf_tree_${repo.replace(/[^a-zA-Z0-9_]/g, "_")}`;

    // 1. Check in-memory $cache first
    const cached = await $cache.get(cacheKey);
    if (cached) {
        try {
            return { ok: true, data: JSON.parse(cached), repo };
        } catch (e) {}
    }

    // 2. Resolve token (optional for public repositories, required if private)
    const token = await $env.get("HF_TOKEN");
    const headers = { "User-Agent": "ApexKit-Hub" };
    if (token && token.trim()) {
        headers["Authorization"] = `Bearer ${token.trim()}`;
    }

    // Hugging Face Tree API with recursive=true and expand=true gives sizes & timestamps
    const url = `https://huggingface.co/api/${REPO_TYPE}/${repo}/tree/main?recursive=true&expand=true`;
    const res = await fetch(url, { headers });

    if (!res.ok) {
        const errText = await res.text().catch(() => "");
        return { ok: false, status: res.status, error: `Hugging Face API error: ${res.status} - ${errText}` };
    }

    const tree = await res.json();

    // 3. Cache tree metadata
    await $cache.set(cacheKey, JSON.stringify(tree), CACHE_TTL_SECONDS);

    return { ok: true, data: tree, repo };
}

/**
 * Helper to fetch and cache a version's checksums.txt
 */
async function getVersionChecksums(repo, versionTag, token) {
    const cacheKey = `hf_checksums_${repo}_${versionTag}`;
    const cached = await $cache.get(cacheKey);
    if (cached) return cached;

    const fileUrl = `https://huggingface.co/${REPO_TYPE}/${repo}/resolve/main/${versionTag}/checksums.txt`;
    const headers = { "User-Agent": "ApexKit-Hub" };
    if (token && token.trim()) {
        headers["Authorization"] = `Bearer ${token.trim()}`;
    }

    try {
        const res = await fetch(fileUrl, { headers });
        if (res.ok) {
            const text = await res.text();
            await $cache.set(cacheKey, text, 86400); // Checksums never change for a tag, cache 24h
            return text;
        }
    } catch (e) {}
    return "";
}

/**
 * GET /info or GET /versions
 * Returns all available versions, binary metadata, sizes, dates, checksums, and CDN links
 */
app.get("/info", async (c) => {
    return handleListVersions(c);
});

app.get("/versions", async (c) => {
    return handleListVersions(c);
});

async function handleListVersions(c) {
    try {
        const token = await $env.get("HF_TOKEN");
        const treeRes = await getHfTree();

        if (!treeRes.ok) {
            return c.json({ error: treeRes.error }, treeRes.status || 502);
        }

        const repo = treeRes.repo;
        const treeItems = Array.isArray(treeRes.data) ? treeRes.data : [];

        // Group files by top-level version directory (e.g. "v0.1.0-beta.1")
        const versionMap = new Map();

        for (const item of treeItems) {
            if (item.type !== "file") continue;

            const parts = item.path.split("/");
            if (parts.length < 2) continue; // Skip root files like .gitattributes, README.md

            const versionTag = parts[0];
            const fileName = parts.slice(1).join("/");

            if (!versionMap.has(versionTag)) {
                versionMap.set(versionTag, {
                    version: versionTag,
                    updated_at: null,
                    checksums_raw: "",
                    artifacts: []
                });
            }

            const versionGroup = versionMap.get(versionTag);
            const itemDate = item.lastCommit?.date || item.lastModified || null;
            if (itemDate && (!versionGroup.updated_at || new Date(itemDate) > new Date(versionGroup.updated_at))) {
                versionGroup.updated_at = itemDate;
            }

            const downloadUrl = `https://huggingface.co/${REPO_TYPE}/${repo}/resolve/main/${item.path}`;

            if (fileName === "checksums.txt" || fileName.endsWith(".sha256")) {
                continue;
            }

            versionGroup.artifacts.push({
                name: fileName,
                path: item.path,
                size: item.size || 0,
                lfs: !!item.lfs,
                updated_at: itemDate,
                download_url: downloadUrl
            });
        }

        // Fetch checksums for each discovered version tag
        const versionsList = Array.from(versionMap.values());
        for (const v of versionsList) {
            const rawChecksums = await getVersionChecksums(repo, v.version, token);
            v.checksums_raw = rawChecksums;

            // Map SHA-256 to each artifact if present in checksums.txt
            const checksumMap = new Map();
            rawChecksums.split("\n").forEach(line => {
                const [hash, file] = line.trim().split(/\s+/);
                if (hash && file) {
                    checksumMap.set(file.trim(), hash.trim());
                }
            });

            v.artifacts.forEach(art => {
                art.sha256 = checksumMap.get(art.name) || null;
            });
        }

        // Sort versions descending (newest first)
        versionsList.sort((a, b) => (b.version > a.version ? 1 : -1));

        return c.json({
            success: true,
            repo: repo,
            latest_version: versionsList[0]?.version || null,
            total_versions: versionsList.length,
            versions: versionsList
        });

    } catch (err) {
        return c.json({ error: err.message || String(err) }, 500);
    }
}

/**
 * POST /latest
 * Resolves the download URL for a specific target OS / platform on the newest version
 * Body payload: { "os": "linux" | "windows" | "macos" | "darwin", "arch": "arm64" | "x86_64", "type": "perf" | "small" }
 */
app.post("/latest", async (c) => {
    try {
        const body = await c.req.json().catch(() => ({}));
        const os = (body.os || "linux").toLowerCase();
        const arch = (body.arch || "x86_64").toLowerCase();
        const buildType = (body.type || "perf").toLowerCase(); // "perf" or "small"

        const treeRes = await getHfTree();
        if (!treeRes.ok) return c.json({ error: treeRes.error }, 502);

        const repo = treeRes.repo;
        const treeItems = Array.isArray(treeRes.data) ? treeRes.data : [];

        // Collect distinct versions
        const versions = Array.from(new Set(
            treeItems
                .filter(i => i.type === "file" && i.path.includes("/"))
                .map(i => i.path.split("/")[0])
        )).sort().reverse();

        const latestTag = versions[0];
        if (!latestTag) return c.json({ error: "No release versions found in repository" }, 404);

        // Pattern matching rules for binaries
        let osKey = "linux";
        if (os === "windows" || os === "win") osKey = "windows";
        if (os === "macos" || os === "darwin" || os === "mac" || os === "apple") osKey = "darwin";

        const tagFiles = treeItems.filter(i => i.path.startsWith(`${latestTag}/`));

        const matched = tagFiles.find(i => {
            const p = i.path.toLowerCase();
            const matchesOs = p.includes(osKey);
            const matchesType = buildType === "small" ? p.includes("-small") : p.includes("-perf");
            const matchesArch = arch === "arm64" || arch === "aarch64" 
                ? (p.includes("aarch64") || p.includes("arm64")) 
                : (p.includes("x86_64") || p.includes("x64"));

            return matchesOs && matchesType && matchesArch && !p.endsWith(".txt");
        }) || tagFiles.find(i => {
            // Fallback: match by OS only
            const p = i.path.toLowerCase();
            return p.includes(osKey) && !p.endsWith(".txt");
        });

        if (!matched) {
            return c.json({ error: `No matching binary found for OS: ${os}, Arch: ${arch}, Type: ${buildType} in ${latestTag}` }, 404);
        }

        const downloadUrl = `https://huggingface.co/${REPO_TYPE}/${repo}/resolve/main/${matched.path}`;

        return c.json({
            success: true,
            version: latestTag,
            filename: matched.path.split("/").pop(),
            size: matched.size,
            download_url: downloadUrl
        });

    } catch (err) {
        return c.json({ error: err.message || String(err) }, 500);
    }
});

export default async function (req) {
    return app.fetch(req);
}