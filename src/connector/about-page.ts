/** Where an owner of a site can turn when the server names no contact of its own. */
const PROJECT_ISSUES = 'https://github.com/kubstack/appwalk/issues';

/** What the owner of a visited site reads after following the address in the user agent. */
export function aboutPage(contact: string | undefined): string {
  const link = contact ? `mailto:${contact}` : PROJECT_ISSUES;
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Appwalk visited your site</title>
<style>body{max-width:38rem;margin:3rem auto;padding:0 1.25rem;font:1rem/1.6 system-ui,sans-serif}h1{font-size:1.6rem;line-height:1.25}h2{font-size:1.1rem;margin-top:2rem}</style>
<h1>Appwalk visited your site</h1>
<p>Appwalk is a tool for testing web applications. Somebody asked it to look for bugs on this site, and it opened the site in a browser, much like a visitor would.</p>
<h2>What it does</h2>
<p>It follows links, fills in fields and looks at what the pages do. It works at about the pace of a person, with at most one test of a site at a time.</p>
<h2>How to stop it</h2>
<p>Write to <a href="${escapeHtml(link)}">${escapeHtml(contact ?? 'the project on GitHub')}</a> with the address of your site, and it will be put on the list of sites Appwalk does not open. You can also refuse requests whose user agent contains <code>Appwalk</code>.</p>
</html>
`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"]/g, (character) => `&#${character.charCodeAt(0)};`);
}
