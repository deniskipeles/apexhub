import React, { useState, useEffect } from 'react';
import { apex } from '@/lib/apexkit';
import { 
    Terminal, Monitor, Check, Copy, Download, ShieldCheck, 
    Apple, Loader2, Package, Sparkles, ExternalLink, Filter, 
    Layers, RefreshCw 
} from 'lucide-react';

interface GitHubArtifact {
    name: string;
    size?: number;
    download_count?: number;
}

interface GitHubReleaseInfo {
    version: string;
    date: string;
    checksums: string;
    artifacts: GitHubArtifact[];
}

interface HfArtifact {
    name: string;
    path: string;
    size: number;
    lfs: boolean;
    updated_at: string | null;
    download_url: string;
    sha256?: string | null;
}

interface HfVersion {
    version: string;
    updated_at: string | null;
    checksums_raw: string;
    artifacts: HfArtifact[];
}

interface HfReleaseResponse {
    repo: string;
    latest_version: string | null;
    total_versions: number;
    versions: HfVersion[];
}

export function DownloadView() {
    const [source, setSource] = useState<'github' | 'hf'>('github');
    const [copied, setCopied] = useState(false);
    const [selectedOS, setSelectedOS] = useState<'unix' | 'windows'>('unix');

    // GitHub Data
    const [githubInfo, setGithubInfo] = useState<GitHubReleaseInfo | null>(null);
    const [isLoadingGithub, setIsLoadingGithub] = useState(true);

    // Hugging Face Data
    const [hfData, setHfData] = useState<HfReleaseResponse | null>(null);
    const [selectedHfVersion, setSelectedHfVersion] = useState<string>('');
    const [hfFlavorFilter, setHfFlavorFilter] = useState<'all' | 'perf' | 'small'>('all');
    const [isLoadingHf, setIsLoadingHf] = useState(true);

    const [downloadingName, setDownloadingName] = useState<string | null>(null);

    const installCmd = selectedOS === 'unix' 
        ? 'curl -fsSL https://api.apexkit.io/api/v1/run/get-install-script | sh' 
        : 'irm https://api.apexkit.io/api/v1/run/get-install-ps1 | iex';

    // Fetch GitHub Releases
    useEffect(() => {
        const fetchGithub = async () => {
            try {
                const data = await apex.webhook('api-downloads').get('/info');
                if (data && data.success) {
                    setGithubInfo({
                        version: data.version || 'v0.1.0',
                        date: data.date || '',
                        checksums: typeof data.checksums === 'string' ? data.checksums : '',
                        artifacts: Array.isArray(data.artifacts) ? data.artifacts : []
                    });
                }
            } catch (err) {
                console.error("Failed to fetch GitHub release info:", err);
            } finally {
                setIsLoadingGithub(false);
            }
        };
        fetchGithub();
    }, []);

    // Fetch Hugging Face Releases
    useEffect(() => {
        const fetchHf = async () => {
            try {
                const data = await apex.webhook('api-downloads-hf').get('/info');
                if (data && data.success && Array.isArray(data.versions)) {
                    setHfData(data);
                    if (data.latest_version) {
                        setSelectedHfVersion(data.latest_version);
                    } else if (data.versions.length > 0) {
                        setSelectedHfVersion(data.versions[0].version);
                    }
                }
            } catch (err) {
                console.error("Failed to fetch HF releases:", err);
            } finally {
                setIsLoadingHf(false);
            }
        };
        fetchHf();
    }, []);

    const handleCopy = () => {
        navigator.clipboard.writeText(installCmd);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
    };

    // GitHub download resolver via backend webhook
    const handleGithubDownload = async (artifactName: string) => {
        setDownloadingName(artifactName);
        try {
            const res = await apex.webhook('api-downloads').post('/latest', { name: artifactName });
            if (res && res.success && res.downloadUrl) {
                triggerBrowserDownload(res.downloadUrl, res.filename || artifactName);
            } else {
                alert(res?.error || "Failed to resolve download link.");
            }
        } catch (err: any) {
            console.error("GitHub Download error:", err);
            alert(err.message || "Failed to initiate download.");
        } finally {
            setDownloadingName(null);
        }
    };

    // Direct browser trigger for CDN / Hugging Face downloads
    const triggerBrowserDownload = (url: string, filename: string) => {
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
    };

    const getOsInfo = (filename: string) => {
        const lower = filename.toLowerCase();
        if (lower.includes('windows') || lower.includes('msvc') || lower.includes('exe')) {
            return { os: 'Windows', icon: <Monitor size={22} /> };
        }
        if (lower.includes('apple') || lower.includes('darwin') || lower.includes('mac')) {
            return { os: 'macOS', icon: <Apple size={22} /> };
        }
        if (lower.includes('linux') || lower.includes('musl') || lower.includes('gnu')) {
            return { os: 'Linux', icon: <Terminal size={22} /> };
        }
        return { os: 'Binary Archive', icon: <Package size={22} /> };
    };

    const getArchInfo = (filename: string) => {
        const lower = filename.toLowerCase();
        if (lower.includes('x86_64') || lower.includes('amd64') || lower.includes('x64')) return 'x86_64';
        if (lower.includes('aarch64') || lower.includes('arm64')) return 'arm64';
        if (lower.includes('universal')) return 'Universal';
        return 'Build';
    };

    // Active HF Version data
    const activeHfVersionObj = hfData?.versions?.find(v => v.version === selectedHfVersion) 
        || hfData?.versions?.[0];

    const filteredHfArtifacts = (activeHfVersionObj?.artifacts || []).filter(art => {
        if (hfFlavorFilter === 'perf') return art.name.toLowerCase().includes('-perf');
        if (hfFlavorFilter === 'small') return art.name.toLowerCase().includes('-small');
        return true;
    });

    const getHashForArtifact = (filename: string) => {
        if (source === 'hf') {
            const art = activeHfVersionObj?.artifacts.find(a => a.name === filename);
            if (art?.sha256) return art.sha256;

            const raw = activeHfVersionObj?.checksums_raw || "";
            const lines = raw.split(/[\r\n]+/);
            const match = lines.find(line => line && line.includes(filename));
            return match ? match.split(/\s+/)[0] : "Hash not provided";
        }

        if (!githubInfo?.checksums) return "Hash pending...";
        const lines = githubInfo.checksums.split(/[\r\n]+/);
        const match = lines.find(line => line && line.includes(filename));
        return match ? match.split(/\s+/)[0] : "Hash not found in manifest";
    };

    const currentVersionTag = source === 'hf' 
        ? (selectedHfVersion || hfData?.latest_version || 'v0.1.0') 
        : (githubInfo?.version || 'v0.1.0');

    const isLoading = source === 'hf' ? isLoadingHf : isLoadingGithub;

    return (
        <div className="p-6 md:p-12 max-w-5xl mx-auto min-h-screen">
            {/* Header */}
            <div className="text-center mb-10">
                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-primary/10 border border-primary/20 text-primary text-xs font-semibold tracking-wide uppercase mb-4 shadow-sm">
                    {isLoading ? (
                        <Loader2 size={12} className="animate-spin" />
                    ) : (
                        <Sparkles size={12} className="text-amber-500" />
                    )}
                    <span>Active Release: {currentVersionTag}</span>
                </div>
                <h1 className="text-4xl md:text-5xl font-extrabold text-foreground mb-4 tracking-tight">
                    Install <span className="text-primary">ApexKit</span>
                </h1>
                <p className="text-lg text-muted max-w-2xl mx-auto leading-relaxed">
                    Single-binary backend runtime with embedded SQLite, zero-build TypeScript, and vector search.
                </p>
            </div>

            {/* Source Selector: GitHub vs Hugging Face */}
            <div className="flex justify-center mb-10">
                <div className="bg-surface/80 p-1.5 rounded-2xl border border-border inline-flex gap-1.5 shadow-sm">
                    <button
                        type="button"
                        onClick={() => setSource('github')}
                        className={`px-5 py-2.5 rounded-xl font-bold text-xs md:text-sm flex items-center gap-2 transition-all cursor-pointer ${
                            source === 'github'
                                ? 'bg-primary text-white shadow-md shadow-primary/20'
                                : 'text-muted hover:text-foreground'
                        }`}
                    >
                        <Package size={16} /> GitHub Releases
                    </button>
                    <button
                        type="button"
                        onClick={() => setSource('hf')}
                        className={`px-5 py-2.5 rounded-xl font-bold text-xs md:text-sm flex items-center gap-2 transition-all cursor-pointer ${
                            source === 'hf'
                                ? 'bg-primary text-white shadow-md shadow-primary/20'
                                : 'text-muted hover:text-foreground'
                        }`}
                    >
                        <Layers size={16} /> Hugging Face Hub (Mirror)
                    </button>
                </div>
            </div>

            {/* Quick Install Terminal Box */}
            <div className="max-w-3xl mx-auto mb-16">
                <div className="bg-surface border border-border rounded-2xl p-1.5 mb-6 flex justify-center w-fit mx-auto shadow-sm">
                    <button 
                        type="button" 
                        onClick={() => setSelectedOS('unix')} 
                        className={`px-6 py-2 rounded-xl text-xs md:text-sm font-semibold transition-all cursor-pointer ${
                            selectedOS === 'unix' ? 'bg-background text-foreground shadow-sm ring-1 ring-border' : 'text-muted hover:text-foreground'
                        }`}
                    >
                        Linux / macOS
                    </button>
                    <button 
                        type="button" 
                        onClick={() => setSelectedOS('windows')} 
                        className={`px-6 py-2 rounded-xl text-xs md:text-sm font-semibold transition-all cursor-pointer ${
                            selectedOS === 'windows' ? 'bg-background text-foreground shadow-sm ring-1 ring-border' : 'text-muted hover:text-foreground'
                        }`}
                    >
                        Windows PowerShell
                    </button>
                </div>

                <div className="bg-zinc-950 border border-border rounded-2xl p-6 md:p-8 shadow-2xl relative group overflow-hidden">
                    <div className="absolute top-0 right-0 p-3 opacity-0 group-hover:opacity-100 transition-opacity">
                        <button 
                            type="button" 
                            onClick={handleCopy} 
                            className="p-2 rounded-lg bg-white/10 hover:bg-white/20 text-zinc-400 hover:text-white transition-colors cursor-pointer"
                            title="Copy command"
                        >
                            {copied ? <Check size={18} className="text-emerald-500" /> : <Copy size={18} />}
                        </button>
                    </div>
                    <div className="font-mono text-sm md:text-base text-zinc-300 break-all pr-12 flex gap-3">
                        <span className="text-primary select-none">$</span>
                        <span>{installCmd}</span>
                    </div>
                </div>
            </div>

            {/* Hugging Face Version & Flavor Controls */}
            {source === 'hf' && (
                <div className="bg-surface/40 border border-border rounded-2xl p-5 mb-8 flex flex-col md:flex-row items-center justify-between gap-4 shadow-sm">
                    <div className="flex flex-wrap items-center gap-3 w-full md:w-auto">
                        <span className="text-xs font-bold uppercase tracking-wider text-muted flex items-center gap-1.5">
                            <Layers size={14} className="text-primary" /> HF Repository:
                        </span>
                        <a 
                            href={`https://huggingface.co/datasets/${hfData?.repo || 'kipeles/apexkit-releases'}`}
                            target="_blank" 
                            rel="noreferrer"
                            className="text-xs font-mono text-primary font-bold hover:underline flex items-center gap-1"
                        >
                            {hfData?.repo || 'kipeles/apexkit-releases'} <ExternalLink size={12} />
                        </a>
                    </div>

                    <div className="flex flex-wrap items-center gap-3 w-full md:w-auto justify-end">
                        {/* Version Dropdown */}
                        <div className="flex items-center gap-2">
                            <span className="text-xs font-bold text-muted">Version:</span>
                            <select
                                value={selectedHfVersion}
                                onChange={(e) => setSelectedHfVersion(e.target.value)}
                                className="bg-background border border-border rounded-xl px-3 py-1.5 text-xs font-mono font-bold text-foreground outline-none focus:ring-2 focus:ring-primary/40 cursor-pointer"
                            >
                                {(hfData?.versions || []).map((v) => (
                                    <option key={v.version} value={v.version}>
                                        {v.version} {v.version === hfData?.latest_version ? '(latest)' : ''}
                                    </option>
                                ))}
                            </select>
                        </div>

                        {/* Flavor Filter */}
                        <div className="flex bg-background border border-border rounded-xl p-1 gap-1">
                            <button
                                type="button"
                                onClick={() => setHfFlavorFilter('all')}
                                className={`px-2.5 py-1 text-xs font-bold rounded-lg transition-all cursor-pointer ${
                                    hfFlavorFilter === 'all' ? 'bg-primary text-white shadow-sm' : 'text-muted hover:text-foreground'
                                }`}
                            >
                                All Builds
                            </button>
                            <button
                                type="button"
                                onClick={() => setHfFlavorFilter('perf')}
                                className={`px-2.5 py-1 text-xs font-bold rounded-lg transition-all cursor-pointer ${
                                    hfFlavorFilter === 'perf' ? 'bg-primary text-white shadow-sm' : 'text-muted hover:text-foreground'
                                }`}
                            >
                                Performance (-perf)
                            </button>
                            <button
                                type="button"
                                onClick={() => setHfFlavorFilter('small')}
                                className={`px-2.5 py-1 text-xs font-bold rounded-lg transition-all cursor-pointer ${
                                    hfFlavorFilter === 'small' ? 'bg-primary text-white shadow-sm' : 'text-muted hover:text-foreground'
                                }`}
                            >
                                Small (-small)
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Artifacts Grid */}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 mb-20">
                {isLoading ? (
                    <div className="col-span-full flex justify-center py-16 text-muted gap-3 text-sm items-center">
                        <Loader2 className="animate-spin text-primary" size={24} /> 
                        <span>Fetching {source === 'hf' ? 'Hugging Face' : 'GitHub'} release assets...</span>
                    </div>
                ) : source === 'hf' ? (
                    filteredHfArtifacts.length > 0 ? (
                        filteredHfArtifacts.map((art) => {
                            const { os, icon } = getOsInfo(art.name);
                            const arch = getArchInfo(art.name);
                            const sizeMb = art.size ? (art.size / 1024 / 1024).toFixed(1) : "";
                            const isPerf = art.name.toLowerCase().includes('-perf');
                            const isSmall = art.name.toLowerCase().includes('-small');

                            return (
                                <div 
                                    key={art.name}
                                    className="bg-surface border border-border rounded-2xl p-6 hover:border-primary/50 transition-all group hover:shadow-xl duration-300 flex flex-col justify-between"
                                >
                                    <div>
                                        <div className="flex items-start justify-between mb-4">
                                            <div className="p-3 bg-background rounded-xl border border-border text-foreground group-hover:text-primary transition-colors">
                                                {icon}
                                            </div>
                                            <div className="flex gap-1.5">
                                                {isPerf && (
                                                    <span className="text-[10px] font-bold uppercase tracking-wider text-purple-400 bg-purple-500/10 px-2 py-0.5 rounded-md border border-purple-500/20">
                                                        Perf
                                                    </span>
                                                )}
                                                {isSmall && (
                                                    <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-md border border-emerald-500/20">
                                                        Small
                                                    </span>
                                                )}
                                                <span className="text-[10px] font-bold uppercase tracking-wider text-muted bg-background px-2 py-0.5 rounded-md border border-border">
                                                    {arch}
                                                </span>
                                            </div>
                                        </div>

                                        <h3 className="text-xl font-bold text-foreground mb-1">{os}</h3>
                                        <div className="text-[11px] text-muted font-mono mb-2 truncate opacity-80" title={art.name}>
                                            {art.name}
                                        </div>
                                        <div className="text-xs text-muted font-bold mb-6">
                                            {sizeMb ? `${sizeMb} MB` : 'Binary'}
                                            {art.lfs && <span className="ml-2 font-normal text-[10px] text-muted-foreground">(Git LFS)</span>}
                                        </div>
                                    </div>

                                    <button 
                                        type="button"
                                        onClick={() => triggerBrowserDownload(art.download_url, art.name)}
                                        className="w-full py-2.5 bg-background border border-border hover:bg-primary hover:text-white text-foreground font-bold rounded-xl transition-all flex items-center justify-center gap-2 cursor-pointer text-xs sm:text-sm shadow-sm"
                                    >
                                        <Download size={15} /> 
                                        <span>Download ({selectedHfVersion})</span>
                                    </button>
                                </div>
                            );
                        })
                    ) : (
                        <div className="col-span-full text-center py-16 text-muted border border-dashed border-border rounded-2xl bg-surface/30">
                            No binaries matched the selected filter in Hugging Face tag <strong>{selectedHfVersion}</strong>.
                        </div>
                    )
                ) : (
                    // GitHub Artifacts List
                    (githubInfo?.artifacts || []).length > 0 ? (
                        githubInfo!.artifacts.map((artifact) => {
                            const { os, icon } = getOsInfo(artifact.name);
                            const arch = getArchInfo(artifact.name);
                            const sizeMb = artifact.size ? (artifact.size / 1024 / 1024).toFixed(1) : "";
                            const isDownloading = downloadingName === artifact.name;

                            return (
                                <div 
                                    key={artifact.name}
                                    className="bg-surface border border-border rounded-2xl p-6 hover:border-primary/50 transition-all group hover:shadow-xl duration-300 flex flex-col justify-between"
                                >
                                    <div>
                                        <div className="flex items-start justify-between mb-4">
                                            <div className="p-3 bg-background rounded-xl border border-border text-foreground group-hover:text-primary transition-colors">
                                                {icon}
                                            </div>
                                            <span className="text-[10px] font-bold uppercase tracking-wider text-muted bg-background px-2 py-0.5 rounded-md border border-border">
                                                {arch}
                                            </span>
                                        </div>

                                        <h3 className="text-xl font-bold text-foreground mb-1">{os}</h3>
                                        <div className="text-[11px] text-muted font-mono mb-2 truncate opacity-80" title={artifact.name}>
                                            {artifact.name}
                                        </div>
                                        <div className="text-xs text-muted font-bold mb-6">
                                            {sizeMb ? `${sizeMb} MB` : 'Release Build'}
                                        </div>
                                    </div>

                                    <button 
                                        type="button"
                                        onClick={() => handleGithubDownload(artifact.name)}
                                        disabled={isDownloading}
                                        className="w-full py-2.5 bg-background border border-border hover:bg-primary hover:text-white text-foreground font-bold rounded-xl transition-all flex items-center justify-center gap-2 cursor-pointer text-xs sm:text-sm disabled:opacity-50 shadow-sm"
                                    >
                                        {isDownloading ? <Loader2 className="animate-spin" size={16} /> : <><Download size={15} /> Download</>}
                                    </button>
                                </div>
                            );
                        })
                    ) : (
                        <div className="col-span-full text-center py-16 text-muted border border-dashed border-border rounded-2xl bg-surface/30">
                            No GitHub binaries found for this release. Try the Hugging Face tab above.
                        </div>
                    )
                )}
            </div>

            {/* Checksums & Verification Table */}
            <div className="bg-surface/30 border border-border rounded-3xl p-6 md:p-8">
                <div className="flex items-center justify-between mb-6 border-b border-border pb-4">
                    <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
                        <ShieldCheck size={20} className="text-emerald-500" /> 
                        Checksum Verification ({source === 'hf' ? 'Hugging Face' : 'GitHub'} - {currentVersionTag})
                    </h3>
                    <span className="text-xs font-mono text-muted uppercase">SHA-256</span>
                </div>

                <div className="space-y-4">
                    {(source === 'hf' ? filteredHfArtifacts : (githubInfo?.artifacts || [])).map(item => (
                        <HashRow 
                            key={item.name} 
                            label={item.name} 
                            hash={getHashForArtifact(item.name)} 
                        />
                    ))}
                    {(source === 'hf' ? filteredHfArtifacts : (githubInfo?.artifacts || [])).length === 0 && (
                        <div className="text-xs text-muted">No verification signatures found for this selection.</div>
                    )}
                </div>
            </div>
        </div>
    );
}

const HashRow = ({ label, hash }: { label: string, hash: string }) => (
    <div>
        <div className="text-[11px] text-muted font-bold mb-1 tracking-wider">{label}</div>
        <code className="block bg-black/30 p-2.5 rounded-xl text-xs font-mono text-zinc-400 break-all border border-border select-all">
            {hash}
        </code>
    </div>
);