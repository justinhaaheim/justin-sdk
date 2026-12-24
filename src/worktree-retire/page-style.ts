/** The look of the two pages of worktree-retire: the report, and the archive's index. */
export const PAGE_STYLE = `
:root{color-scheme:light dark;--bg:#fbfaf8;--fg:#1b1a18;--muted:#66635c;--line:#dcd8d0;--card:#fff;--go:#2c6b41;--stay:#2f5d9e;--warn:#9a4318}
@media (prefers-color-scheme:dark){:root{--bg:#17181a;--fg:#e8e6e1;--muted:#a29f97;--line:#383a3e;--card:#1f2124;--go:#7dc79b;--stay:#84b0ee;--warn:#e8a477}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:17px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;overflow-wrap:anywhere}
main{max-width:1000px;margin:0 auto;padding:32px 24px 120px}
h1{font-size:32px;line-height:1.2;margin:0 0 12px}
h2{font-size:25px;line-height:1.3;margin:88px 0 8px;padding-top:24px;border-top:2px solid var(--line)}
h3{font-size:19px;margin:48px 0 4px}
h4{font-size:16px;margin:32px 0 8px;color:var(--muted)}
p{margin:0 0 14px;max-width:46em}
a{color:var(--stay)}
.muted,.meta{color:var(--muted)}
.meta{font-size:15px}
.numbers{display:grid;grid-template-columns:repeat(3,1fr);gap:16px;margin:24px 0}
.numbers div{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px 20px}
.numbers b{display:block;font-size:44px;line-height:1.1}
.go b{color:var(--go)}.stay b{color:var(--stay)}
.warn{color:var(--warn)}
.two{display:grid;grid-template-columns:1fr 1fr;gap:0 40px}
ul,ol{margin:0 0 14px;padding-left:24px}
li{margin:0 0 10px}
.parts{list-style:none;padding:0}
.parts li{display:grid;grid-template-columns:4.5em 1fr;gap:0 12px;padding:10px 0;margin:0;border-top:1px solid var(--line)}
.parts b{font-size:22px;line-height:1.3;text-align:right}
.rows{list-style:none;padding:0}
.rows>li{padding:14px 0;margin:0;border-top:1px solid var(--line)}
.rows .name{font-weight:650}
.rows div{margin-top:3px}
.short{columns:2;column-gap:40px}
.short>li{break-inside:avoid;padding:8px 0;font-size:15px;line-height:1.45}
@media (max-width:700px){main{padding:20px 16px 80px}h1{font-size:27px}h2{font-size:22px;margin-top:64px}.numbers{gap:8px}.numbers div{padding:12px 10px;font-size:14px;line-height:1.35}.numbers b{font-size:27px}.two{display:block}.short{columns:1}.parts li{grid-template-columns:3em 1fr}}
`;
