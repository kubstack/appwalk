export const REPORT_CSS = `
  :root{
    color-scheme:light dark;
    --bg:#ffffff; --ink:#16161c; --muted:#62626e; --line:#e5e5eb; --soft:#f5f5f8;
    --bad:#c8261b; --check:#e08a00; --check-text:#8f5600; --ok:#1c8a55; --ok-text:#177245; --limited:#8cc7a8; --open:#b9b9c6;
  }
  @media (prefers-color-scheme:dark){
    :root{
      --bg:#121216; --ink:#f0f0f4; --muted:#a2a2b0; --line:#2b2b34; --soft:#1b1b22;
      --bad:#ff7a6b; --check:#f3b13f; --check-text:#f3b13f; --ok:#55c98d; --ok-text:#55c98d; --limited:#3f7a5c; --open:#5b5b69;
    }
  }
  *{ box-sizing:border-box; min-width:0; }
  [hidden], .js .view:not(.on){ display:none !important; }
  html{ -webkit-text-size-adjust:100%; }
  /* A page is opened at the top of the report; the browser would scroll its first line to the edge and hide the header. */
  .js .view{ scroll-margin-top:100000px; }
  body{ margin:0; background:var(--bg); color:var(--ink); font:16px/1.5 Geist,system-ui,-apple-system,"Segoe UI",sans-serif; overflow-wrap:anywhere; }
  h1,h2,h3,h4,p,ol,ul,dl,dd{ margin:0; padding:0; }
  h1,h2,h3{ font-weight:600; text-wrap:balance; }
  a{ color:inherit; text-underline-offset:3px; }
  button{ font:inherit; color:inherit; background:none; border:0; padding:0; cursor:pointer; }
  :focus-visible{ outline:2px solid currentColor; outline-offset:2px; border-radius:4px; }
  code,pre{ font:13.5px/1.5 "Geist Mono",ui-monospace,Menlo,monospace; }
  summary{ cursor:pointer; list-style:none; }
  summary::-webkit-details-marker{ display:none; }
  .wrap{ max-width:1080px; margin:0 auto; padding-left:24px; padding-right:24px; }
  .muted, .state.open{ color:var(--muted); }
  .small{ font-size:14.5px; }
  .critical, .state.bad, .chip.critical{ color:var(--bad); }
  .warning, .state.check{ color:var(--check-text); }
  .success, .state.ok, .state.limited, .chip.success{ color:var(--ok-text); }
  .chip{ font-size:14.5px; font-weight:500; }
  .chip.muted{ color:var(--muted); }
  .tag{ flex:none; padding:0 8px; border-radius:5px; box-shadow:inset 0 0 0 1px var(--line); color:var(--muted); font-size:13.5px; white-space:nowrap; }
  .dot{ flex:none; width:12px; height:12px; border-radius:3px; background:var(--open); }
  .dot.bad, .bar .bad{ background:var(--bad); }
  .dot.check, .bar .check{ background:var(--check); }
  .dot.ok, .bar .ok{ background:var(--ok); }
  .dot.limited, .bar .limited{ background:var(--limited); }
  .bar .open{ background:var(--open); }
  .bar{ display:flex; gap:3px; height:12px; }
  .bar i{ flex:1 1 0; min-width:4px; border-radius:3px; }
  .bar.small{ height:8px; }
  .bar.small i{ flex:0 1 32px; min-width:1px; border-radius:2px; }
  .arrow{ color:var(--muted); font-size:22px; line-height:1; }

  .head{ background:#17171e; color:#f3f3f7; --muted:#a5a5b4; --bad:#ff6a59; --check:#ffb938; --ok:#4fd093; --limited:#3f8463; --open:#6a6a7a; }
  .top{ display:flex; flex-wrap:wrap; gap:2px 16px; justify-content:space-between; padding-top:18px; font-size:15px; }
  .top b{ font-weight:600; }
  h1{ margin:clamp(18px,2.4vw,28px) 0 0; font-size:clamp(28px,3.4vw,36px); line-height:1.05; letter-spacing:-.035em; }
  .stamp{ color:var(--muted); margin-top:8px; font-size:15px; }
  .stamp .dot{ display:inline-block; width:8px; height:8px; margin-right:8px; border-radius:50%; }
  .stamp.success .dot{ background:var(--ok); }
  .stamp.warning .dot{ background:var(--check); }
  .stamp.critical .dot{ background:var(--bad); }
  .result .bar{ margin-top:18px; }
  .breakdown{ display:flex; flex-wrap:wrap; gap:4px 44px; margin-top:12px; }
  .breakdown a{ display:flex; align-items:center; gap:10px; min-height:36px; text-decoration:none; }
  .breakdown b{ flex:none; font-size:20px; line-height:1; font-weight:600; letter-spacing:-.02em; font-variant-numeric:tabular-nums; }
  .breakdown span:last-child{ color:var(--muted); }
  .breakdown a:hover span:last-child, .tabs a:hover{ color:#fff; }
  .tabs{ display:flex; gap:26px; margin-top:8px; overflow-x:auto; scrollbar-width:none; }
  .tabs a{ flex:none; padding:12px 0; border-bottom:3px solid transparent; color:var(--muted); font-weight:500; text-decoration:none; }
  .tabs a[aria-current]{ color:#fff; border-color:#fff; }
  .tabs a:focus-visible{ outline-offset:-2px; }
  .js .detail .result{ display:none; }

  main{ min-height:55vh; padding-top:clamp(24px,3.5vw,40px); padding-bottom:64px; }
  footer{ padding-top:16px; padding-bottom:32px; color:var(--muted); font-size:14px; }
  h2{ font-size:24px; line-height:1.15; letter-spacing:-.02em; }
  h2 ~ h2{ margin-top:44px; }
  h3{ margin:36px 0 8px; font-size:19px; letter-spacing:-.01em; }
  h4{ margin:22px 0 3px; font-size:15px; font-weight:600; }
  .lead{ max-width:64ch; margin:4px 0 14px; color:var(--muted); }
  .empty{ margin-top:8px; color:var(--muted); }
  .back{ display:inline-flex; align-items:center; min-height:44px; margin-top:-12px; color:var(--muted); text-decoration:none; }
  .back:hover{ color:var(--ink); }

  .problem{ margin-bottom:28px; padding:14px 16px; border-radius:10px; background:color-mix(in srgb,var(--check) 13%,var(--bg)); overflow-wrap:anywhere; }
  .problem.bad{ background:color-mix(in srgb,var(--bad) 10%,var(--bg)); }
  .problem h4, .wrong h4:first-child{ margin-top:0; }
  .problem p + p, .problem ul, .problem ul + p{ margin-top:6px; }
  .problem ul{ padding-left:20px; }
  .changed{ width:100%; margin:14px 0; border-collapse:collapse; table-layout:fixed; }
  .changed th, .changed td{ padding:8px 16px 8px 0; border-bottom:1px solid var(--line); color:var(--muted); text-align:left; vertical-align:top; }
  .changed th{ padding-top:0; font-size:14.5px; font-weight:400; }
  .changed b{ color:var(--ink); font-weight:600; }
  .problem-row, .row{ display:flex; align-items:baseline; gap:14px; padding:13px 0; border-top:1px solid var(--line); text-decoration:none; }
  .problem-row{ gap:16px; padding:18px 0; }
  .problem-row .text{ flex:1; }
  .problem-row .text > *{ display:block; max-width:74ch; }
  .problem-row b{ font-size:18px; font-weight:600; letter-spacing:-.01em; }
  .problem-row .small{ margin-top:6px; }
  .problem-row .arrow{ align-self:center; }
  .problem-row:hover b, .row:hover b{ text-decoration:underline; }
  .row b{ flex:1; font-weight:500; }
  .facts{ flex:none; display:flex; gap:14px; color:var(--muted); font-size:14.5px; }
  .owner{ width:150px; }
  .has{ width:120px; }
  /* Keeps the line of text that the rest of the row is aligned to. */
  .has:empty::before{ content:"\\200b"; }
  .facts .state{ width:150px; text-align:right; }
  .rows{ margin-top:28px; }
  .unrecorded{ margin-top:28px; padding-top:22px; border-top:1px solid var(--line); }
  .unrecorded h3{ margin-top:0; }
  .unrecorded > p{ max-width:62ch; margin:4px 0 16px; color:var(--muted); }

  .cards{ display:grid; grid-template-columns:repeat(auto-fill,minmax(min(100%,440px),1fr)); gap:14px 56px; align-items:start; margin-top:18px; }
  .card{ padding:18px 0 20px; border-top:1px solid var(--line); }
  .card header{ display:flex; align-items:baseline; gap:12px; margin-bottom:10px; }
  .card h3{ flex:1; margin:0; font-size:18px; }
  .card .state{ font-size:14.5px; }
  .card dl > div{ display:grid; grid-template-columns:124px minmax(0,1fr); gap:12px; padding:5px 0; }
  .card dt{ color:var(--muted); font-size:15px; }
  .card b{ font-weight:600; }
  .card p{ margin-top:8px; }
  .persona{ display:grid; grid-template-columns:190px minmax(0,1fr) 210px auto; gap:4px 28px; padding:18px 0; border-top:1px solid var(--line); text-decoration:none; }
  .persona b{ display:block; font-size:18px; font-weight:600; letter-spacing:-.01em; }
  .persona:hover b{ text-decoration:underline; }
  .persona .arrow{ align-self:center; }
  .persona .bar{ margin:8px 0 6px; }
  .persona .state{ white-space:nowrap; }
  .persona .bar:empty{ display:none; }
  .title h2 span{ color:var(--muted); font-weight:400; font-size:15.5px; letter-spacing:0; }

  .filters{ display:flex; flex-wrap:wrap; gap:8px; margin:14px 0 10px; }
  .filters button, .fold.button > summary{ display:inline-flex; align-items:center; gap:8px; min-height:40px; padding:0 14px; border-radius:20px; box-shadow:inset 0 0 0 1px var(--line); font-size:15px; }
  .filters [aria-pressed="true"]{ background:var(--ink); color:var(--bg); box-shadow:none; }

  .title{ padding:4px 0 26px; }
  .title h2{ margin:8px 0; font-size:clamp(28px,4vw,38px); line-height:1.08; letter-spacing:-.03em; }
  .title h2 span{ font-size:20px; }
  .title p{ max-width:70ch; }
  .title .small{ margin-top:8px; }
  .title:has(+ .wrong){ padding-bottom:14px; }
  .wrong{ margin-bottom:26px; font-size:20px; line-height:1.45; }
  .wrong p{ max-width:62ch; }
  .wrong p + p{ margin-top:12px; }
  .picture{ margin:16px 0 30px; }
  .picture > div{ overflow:auto; }
  .picture button{ display:block; cursor:zoom-in; }
  .picture button:focus-visible{ outline-offset:-2px; }
  .picture img{ display:block; max-width:100%; max-height:560px; border:1px solid var(--line); border-radius:8px; }
  .picture figcaption{ margin-top:8px; color:var(--muted); font-size:14.5px; }
  .picture [aria-expanded="true"]{ cursor:zoom-out; }
  .picture [aria-expanded="true"] img{ max-width:none; max-height:none; }
  .badge{ display:inline-block; padding:3px 11px; border-radius:6px; background:var(--soft); font-size:14.5px; font-weight:600; }
  .badge.bad{ color:var(--bad); background:color-mix(in srgb,var(--bad) 11%,var(--bg)); }
  .badge.check{ color:var(--check-text); background:color-mix(in srgb,var(--check) 16%,var(--bg)); }
  .badge.ok{ color:var(--ok-text); background:color-mix(in srgb,var(--ok) 12%,var(--bg)); }
  .badge.limited{ color:var(--ok-text); box-shadow:inset 0 0 0 1px var(--limited); background:none; }
  .proof{ list-style:none; display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); margin-bottom:32px; border:solid var(--line); border-width:1px 0; }
  .proof li{ position:relative; padding:14px 20px 16px 30px; }
  .proof li:nth-child(2):last-child{ grid-column:span 2; }
  .proof li::before{ content:""; position:absolute; left:0; top:16px; width:20px; height:20px; border-radius:50%; box-shadow:inset 0 0 0 2px var(--open); font-size:13px; font-weight:700; line-height:20px; text-align:center; }
  .proof .done::before{ content:"✓"; background:var(--ink); color:var(--bg); box-shadow:none; }
  .proof .none::before{ content:"–"; color:var(--muted); }
  .proof b, .proof span{ display:block; }
  .proof b{ font-weight:600; }
  .proof span{ margin-top:2px; color:var(--muted); font-size:14.5px; }
  .proof a{ color:var(--ink); }
  .columns{ display:grid; grid-template-columns:minmax(0,1.1fr) minmax(0,1fr); gap:32px 56px; align-items:start; }
  .columns > div > h4:first-child{ margin-top:0; }
  .story p{ max-width:62ch; }
  .story p + p, .story ul + p{ margin-top:8px; }

  .steps{ list-style:none; counter-reset:step; }
  .steps li{ position:relative; counter-increment:step; padding:6px 0 6px 38px; }
  .steps li::before{ content:counter(step); position:absolute; left:0; top:7px; width:24px; height:24px; border-radius:50%; background:var(--soft); box-shadow:inset 0 0 0 1px var(--line); font-size:12.5px; line-height:24px; text-align:center; font-variant-numeric:tabular-nums; }
  .steps li:not(:last-child)::after{ content:""; position:absolute; left:12px; top:34px; bottom:-4px; width:1px; background:var(--line); }
  .verb{ color:var(--muted); }
  .target{ font-weight:500; }
  .value{ padding:1px 6px; border-radius:5px; background:var(--soft); box-shadow:inset 0 0 0 1px var(--line); -webkit-box-decoration-break:clone; box-decoration-break:clone; }
  .step-note{ font-size:14px; }
  .issues, .expectations{ padding-left:20px; }
  .issues li + li, .expectations > li + li{ margin-top:4px; }
  .checks{ list-style:none; }

  .fold{ margin-top:12px; }
  .fold > summary{ color:var(--muted); }
  .fold > summary:hover{ color:var(--ink); }
  .fold > summary::before{ content:"›"; display:inline-block; width:16px; }
  .fold[open] > summary::before{ transform:rotate(90deg); }
  .fold.button > summary{ color:inherit; }
  .fold.button > summary::before{ display:none; }
  .fold pre, .code{ margin:10px 0 0; padding:14px 16px; border-radius:10px; background:var(--soft); overflow:auto; }
  .fold pre:not(.code){ max-height:340px; white-space:pre-wrap; }
  .code{ overflow-wrap:normal; }
  .code i{ font-style:normal; color:var(--ok-text); }
  .command{ display:inline-block; margin:0 0 18px; padding:9px 14px; border-radius:8px; background:var(--soft); }

  .group{ display:grid; grid-template-columns:200px minmax(0,1fr); gap:0 32px; padding:6px 0; border-top:1px solid var(--line); }
  .group header{ padding:12px 0; }
  .group header a{ display:block; font-size:18px; font-weight:600; letter-spacing:-.01em; text-decoration:none; }
  .group header a:hover, .test summary:hover b{ text-decoration:underline; }
  .group header span{ color:var(--muted); font-size:15px; }
  .test + .test{ border-top:1px solid var(--line); }
  .test summary{ display:flex; flex-wrap:wrap; gap:0 14px; padding:14px 0; }
  .test summary b{ flex:1; font-weight:500; }
  .test summary .small{ width:100%; }
  .test .expected{ font-size:14.5px; }
  .test[open] .arrow{ transform:rotate(90deg); }
  .test .code{ margin-top:0; }
  .test p{ margin:10px 0 18px; }

  .neighbours{ display:grid; grid-template-columns:1fr 1fr; gap:16px; margin-top:44px; padding-top:16px; border-top:1px solid var(--line); }
  .neighbours a{ font-weight:500; text-decoration:none; }
  .neighbours a:hover{ text-decoration:underline; }
  .neighbours a span{ display:block; font-size:14.5px; font-weight:400; }
  .next{ text-align:right; }

  .endpoints{ list-style:none; font-size:14px; }
  .endpoints li{ display:grid; grid-template-columns:62px minmax(0,1fr) 170px 52px 110px; gap:12px; align-items:baseline; padding:9px 0; border-top:1px solid var(--line); }
  .endpoints li > :nth-child(n+4){ text-align:right; font-variant-numeric:tabular-nums; }
  .group-fold{ margin:0; border-top:1px solid var(--line); }
  .group-fold > summary{ display:flex; flex-wrap:wrap; align-items:baseline; gap:2px 12px; padding:13px 0; }
  .group-fold > summary::before{ width:8px; }
  .group-fold > summary b{ color:var(--ink); }

  @media (max-width:760px){
    .wrap{ padding-left:16px; padding-right:16px; }
    .breakdown{ display:grid; grid-template-columns:auto auto; justify-content:space-between; gap:0 10px; margin-top:10px; }
    .breakdown a{ gap:8px; }
    .breakdown span:last-child{ font-size:15px; }
    .tabs{ gap:17px; }
    .tabs a{ font-size:15px; }
    .proof{ grid-template-columns:minmax(0,1fr); }
    .proof li{ padding:12px 0 12px 30px; }
    .proof li:nth-child(2):last-child{ grid-column:auto; }
    .proof li + li{ border-top:1px solid var(--line); }
    .proof li::before{ top:14px; }
    .columns{ grid-template-columns:minmax(0,1fr); }
    .wrong{ font-size:18px; }
    .problem-row{ gap:12px; }
    .row{ position:relative; flex-wrap:wrap; gap:0 12px; padding-right:24px; }
    .row b{ flex:1 1 calc(100% - 24px); }
    .facts{ flex-wrap:wrap; gap:0 12px; width:100%; padding-left:24px; font-size:14px; }
    .facts > *, .facts .state{ width:auto; }
    .has:empty{ display:none; }
    .persona{ grid-template-columns:minmax(0,1fr) auto; padding:16px 0; }
    .persona > *{ grid-column:1; }
    .persona > .arrow{ grid-column:2; grid-row:1 / 4; }
    .row .arrow{ position:absolute; right:2px; top:50%; margin-top:-11px; }
    .group{ grid-template-columns:minmax(0,1fr); padding:10px 0 4px; }
    .group header{ padding:6px 0 0; }
    .group header a{ display:inline; margin-right:8px; }
    .code{ font-size:12.5px; }
    .endpoints li{ grid-template-columns:minmax(0,1fr) auto auto; gap:0 12px; }
    .endpoints code{ grid-column:1 / -1; grid-row:1; }
    .endpoints .who{ display:none; }
  }
`;
