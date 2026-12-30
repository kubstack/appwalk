/** Shows one page of the report at a time, chosen by the address fragment, so the browser's back button and a copied
 * link work. Without scripts every page is simply shown, one below the other. */
export const REPORT_SCRIPT = `
  (function(){
    var all = function(selector){ return Array.prototype.slice.call(document.querySelectorAll(selector)); };
    var views = all('.view'), tabs = all('.tabs a'), positions = {}, current = null, restore = true;
    // Moves the row of tabs only when the open one does not fit in it.
    function reveal(tab){
      var row = tab.parentNode, left = tab.offsetLeft - row.offsetLeft, right = left + tab.offsetWidth;
      if (left < row.scrollLeft) row.scrollLeft = left;
      else if (right > row.scrollLeft + row.clientWidth) row.scrollLeft = right - row.clientWidth;
    }
    function show(){
      var id = '';
      try { id = decodeURIComponent(location.hash.slice(1)); } catch (error) { /* a malformed fragment shows the start page */ }
      var next = views.filter(function(view){ return view.id === id; })[0] || views[0];
      if (current) positions[current.id] = lastScroll;
      current = next;
      views.forEach(function(view){ view.classList.toggle('on', view === next); });
      tabs.forEach(function(tab){
        var active = tab.getAttribute('href') === '#' + next.dataset.tab;
        if (active) { tab.setAttribute('aria-current', 'page'); reveal(tab); }
        else tab.removeAttribute('aria-current');
      });
      document.body.classList.toggle('detail', !tabs.some(function(tab){ return tab.getAttribute('href') === '#' + next.id; }));
      window.scrollTo(0, restore ? positions[next.id] || 0 : 0);
      restore = true;
    }
    // The browser scrolls to the target of a fragment before it reports the change, so the place is remembered as it goes.
    var lastScroll = 0;
    document.addEventListener('click', function(event){
      lastScroll = window.scrollY;
      var link = event.target.closest('a[href^="#"]');
      if (link) restore = link.classList.contains('back');
      var filter = event.target.closest('[data-filter]');
      if (filter) applyFilter(filter.dataset.filter);
      var picture = event.target.closest('.picture button');
      if (picture) picture.setAttribute('aria-expanded', String(picture.getAttribute('aria-expanded') !== 'true'));
    });
    function applyFilter(state){
      all('.filters button').forEach(function(button){ button.setAttribute('aria-pressed', String(button.dataset.filter === state)); });
      all('#flows .row').forEach(function(row){ row.hidden = state !== '' && row.dataset.state !== state; });
    }
    if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
    window.addEventListener('hashchange', show);
    show();
  })();
`;
