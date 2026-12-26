/** The name the source declares, which a generated test calls. */
export const SCROLL_ONE_SCREEN_NAME = 'scrollOneScreen';

/**
 * The source of an in-page function that scrolls the document by one screen, and when the document does not move,
 * the largest container that can scroll. A mouse wheel acts where the pointer is (the top-left corner, with no mouse
 * movement yet), so a page whose content scrolls inside a container, as in most application shells, would not move.
 *
 * It is kept as source text because a generated test carries it verbatim, and a compiled function's own text depends
 * on the toolchain that built it. The text runs in the browser and sits in a TypeScript test file, so it must be valid
 * as both: nothing that needs a type annotation.
 */
export const SCROLL_ONE_SCREEN_SOURCE = `function ${SCROLL_ONE_SCREEN_NAME}() {
  const candidateGroups = [
    () => (document.scrollingElement ? [document.scrollingElement] : []),
    () =>
      Array.from(document.querySelectorAll('*'))
        .filter((element) => {
          const overflow = getComputedStyle(element).overflowY;
          return (overflow === 'auto' || overflow === 'scroll') && element.scrollHeight > element.clientHeight;
        })
        .sort((a, b) => b.clientHeight * b.clientWidth - a.clientHeight * a.clientWidth),
  ];
  for (const candidates of candidateGroups) {
    for (const element of candidates()) {
      const before = element.scrollTop;
      element.scrollBy(0, element.clientHeight);
      if (element.scrollTop !== before) return;
    }
  }
}`;
