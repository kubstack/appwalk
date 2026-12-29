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
  .bar.small{ height:8px; margin-top:auto; }
  .bar.small i{ flex:0 1 32px; border-radius:2px; }
  .arrow{ color:var(--muted); font-size:22px; line-height:1; }

  .head{ background:#17171e; color:#f3f3f7; --muted:#a5a5b4; --bad:#ff6a59; --check:#ffb938; --ok:#4fd093; --limited:#3f8463; --open:#6a6a7a; }
  .top{ display:flex; flex-wrap:wrap; gap:2px 16px; justify-content:space-between; padding-top:18px; font-size:15px; }
  .top b{ font-weight:600; }
  h1{ margin:clamp(22px,3.6vw,40px) 0 8px; font-size:clamp(32px,4.4vw,46px); line-height:1.05; letter-spacing:-.035em; }
  .stamp{ color:var(--muted); font-size:15px; margin-bottom:clamp(18px,2.6vw,26px); }
  .stamp .dot{ display:inline-block; width:8px; height:8px; margin-right:8px; border-radius:50%; }
  .stamp.success .dot{ background:var(--ok); }
  .stamp.warning .dot{ background:var(--check); }
  .stamp.critical .dot{ background:var(--bad); }
  .breakdown{ display:flex; flex-wrap:wrap; gap:4px 44px; margin-top:16px; }
  .breakdown a{ display:flex; align-items:center; gap:10px; min-height:36px; text-decoration:none; }
  .breakdown b{ font-size:26px; line-height:1; font-weight:600; letter-spacing:-.02em; font-variant-numeric:tabular-nums; }
  .breakdown span:last-child{ color:var(--muted); }
  .breakdown a:hover span:last-child, .tabs a:hover{ color:#fff; }
  .tabs{ display:flex; gap:26px; margin-top:18px; overflow-x:auto; scrollbar-width:none; }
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
  .problem h4{ margin-top:0; }
  .problem p + p, .problem ul{ margin-top:6px; }
  .problem ul{ padding-left:20px; }
  .changed{ margin:14px 0; padding:14px 16px; border-radius:10px; background:var(--soft); box-shadow:inset 3px 0 0 var(--check); }
  .changed h4{ margin-top:0; }
  .changed table{ width:100%; margin:12px 0; border-collapse:collapse; table-layout:fixed; }
  .changed th, .changed td{ padding:7px 12px 7px 0; border-top:1px solid var(--line); text-align:left; vertical-align:top; }
  .changed th{ border-top:0; color:var(--muted); font-size:14.5px; font-weight:500; }
  .changed mark{ padding:0 3px; border-radius:3px; background:color-mix(in srgb,var(--check) 32%,var(--bg)); color:inherit; }
  .problem-row, .row{ display:flex; align-items:baseline; gap:14px; padding:13px 0; border-top:1px solid var(--line); text-decoration:none; }
  .problem-row{ gap:16px; padding:18px 0; }
  .problem-row .text{ flex:1; }
  .problem-row .text > *{ display:block; max-width:74ch; }
  .problem-row b{ font-size:18px; font-weight:600; letter-spacing:-.01em; }
  .problem-row .small{ margin-top:6px; }
  .problem-row .arrow{ align-self:center; }
  .problem-row:hover b, .row:hover b{ text-decoration:underline; }
  .row b{ flex:1; font-weight:500; }
  .row .state{ font-size:14.5px; }
  .rows{ margin-top:28px; }
  .unrecorded{ margin-top:28px; padding-top:22px; border-top:1px solid var(--line); }
  .unrecorded h3{ margin-top:0; }
  .unrecorded > p{ max-width:62ch; margin:4px 0 16px; color:var(--muted); }

  .cards{ display:grid; grid-template-columns:repeat(auto-fill,minmax(min(100%,300px),1fr)); gap:14px; margin-top:18px; }
  .cards.wide{ grid-template-columns:repeat(auto-fill,minmax(min(100%,440px),1fr)); align-items:start; }
  .card{ padding:18px 20px; border-radius:14px; box-shadow:inset 0 0 0 1px var(--line); }
  .card header{ display:flex; align-items:baseline; gap:12px; margin-bottom:10px; }
  .card h3{ flex:1; margin:0; font-size:18px; }
  .card .state{ font-size:14.5px; }
  .card dl > div{ display:grid; grid-template-columns:118px minmax(0,1fr); padding:5px 0; }
  .card dt{ color:var(--muted); font-size:15px; }
  .card b{ font-weight:600; }
  .card p{ margin-top:8px; }
  .persona{ display:flex; flex-direction:column; text-decoration:none; }
  .persona:hover{ background:var(--soft); }
  .persona b{ font-size:19px; letter-spacing:-.015em; }
  .persona b span, .title h2 span{ color:var(--muted); font-weight:400; font-size:15.5px; letter-spacing:0; }
  .persona b span{ margin-left:6px; }
  .persona .about{ display:-webkit-box; -webkit-line-clamp:3; -webkit-box-orient:vertical; overflow:hidden; margin:4px 0 16px; color:var(--muted); font-size:15px; }
  .persona .bar + .small{ margin-top:8px; }

  .filters{ display:flex; flex-wrap:wrap; gap:8px; margin:14px 0 10px; }
  .filters button, .fold.button > summary{ display:inline-flex; align-items:center; gap:8px; min-height:40px; padding:0 14px; border-radius:20px; box-shadow:inset 0 0 0 1px var(--line); font-size:15px; }
  .filters [aria-pressed="true"]{ background:var(--ink); color:var(--bg); box-shadow:none; }

  .title{ padding:4px 0 26px; }
  .title h2{ margin:8px 0; font-size:clamp(28px,4vw,38px); line-height:1.08; letter-spacing:-.03em; }
  .title h2 span{ font-size:20px; }
  .title p{ max-width:70ch; }
  .title .small{ margin-top:8px; }
  .badge{ display:inline-block; padding:3px 11px; border-radius:6px; background:var(--soft); font-size:14.5px; font-weight:600; }
  .badge.bad{ color:var(--bad); background:color-mix(in srgb,var(--bad) 11%,var(--bg)); }
  .badge.check{ color:var(--check-text); background:color-mix(in srgb,var(--check) 16%,var(--bg)); }
  .badge.ok{ color:var(--ok-text); background:color-mix(in srgb,var(--ok) 12%,var(--bg)); }
  .badge.limited{ color:var(--ok-text); box-shadow:inset 0 0 0 1px var(--limited); background:none; }
  .proof{ list-style:none; display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); margin:-4px 0 34px; border-radius:14px; box-shadow:inset 0 0 0 1px var(--line); }
  .proof li{ position:relative; padding:16px 20px 18px 52px; }
  .proof li:nth-child(2):last-child{ grid-column:span 2; }
  .proof li + li{ border-left:1px solid var(--line); }
  .proof li::before{ content:""; position:absolute; left:20px; top:18px; width:20px; height:20px; border-radius:50%; box-shadow:inset 0 0 0 2px var(--open); font-size:13px; font-weight:700; line-height:20px; text-align:center; }
  .proof .done::before{ content:"✓"; background:var(--ink); color:var(--bg); box-shadow:none; }
  .proof .none::before{ content:"–"; color:var(--muted); }
  .proof b, .proof span{ display:block; }
  .proof b{ font-weight:600; }
  .proof span{ margin-top:2px; color:var(--muted); font-size:14.5px; }
  .proof a{ color:var(--ink); }
  .columns{ display:grid; grid-template-columns:minmax(0,1.1fr) minmax(0,1fr); gap:32px 56px; align-items:start; }
  .columns > div > h4:first-child{ margin-top:0; }
  .story p{ max-width:62ch; }
  .story .problem{ margin-bottom:0; }
  .story .problem p{ font-size:18px; line-height:1.45; }

  .steps{ list-style:none; counter-reset:step; }
  .steps li{ position:relative; counter-increment:step; padding:6px 0 6px 38px; }
  .steps li::before{ content:counter(step); position:absolute; left:0; top:7px; width:24px; height:24px; border-radius:50%; background:var(--soft); box-shadow:inset 0 0 0 1px var(--line); font-size:12.5px; line-height:24px; text-align:center; font-variant-numeric:tabular-nums; }
  .steps li:not(:last-child)::after{ content:""; position:absolute; left:12px; top:34px; bottom:-4px; width:1px; background:var(--line); }
  .verb{ color:var(--muted); }
  .target{ font-weight:500; }
  .value{ padding:1px 6px; border-radius:5px; background:var(--soft); box-shadow:inset 0 0 0 1px var(--line); -webkit-box-decoration-break:clone; box-decoration-break:clone; }
  .step-note{ font-size:14px; }
  .issues, .expectations{ padding-left:20px; }
  .issues li + li, .expectations li + li{ margin-top:4px; }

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
    .breakdown b{ font-size:20px; }
    .breakdown span:last-child{ font-size:15px; }
    .tabs{ gap:17px; margin-top:12px; }
    .tabs a{ font-size:15px; }
    .proof{ grid-template-columns:minmax(0,1fr); }
    .proof li{ padding:12px 16px 12px 48px; }
    .proof li:nth-child(2):last-child{ grid-column:auto; }
    .proof li + li{ border-left:0; border-top:1px solid var(--line); }
    .proof li::before{ left:16px; top:14px; }
    .columns{ grid-template-columns:minmax(0,1fr); }
    .story .problem p{ font-size:17px; }
    .card{ padding:16px; }
    .problem-row{ gap:12px; }
    .row{ position:relative; flex-wrap:wrap; gap:0 12px; padding-right:24px; }
    .row b{ flex:1 1 calc(100% - 170px); }
    .row .state{ order:3; width:100%; padding-left:24px; font-size:14px; }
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
