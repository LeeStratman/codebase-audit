'use strict';

// Reference: how every number is measured, and what it can't tell you.
const ReferenceView = (() => {
  function render(route) {
    return {
      title: 'Reference',
      crumbs: [],
      html: `<header class="page-head"><h1 tabindex="-1">Reference</h1></header>${Methodology.page()}`,
      mount(root) {
        if (!route.anchor) return;
        const el = root.querySelector(`#${CSS.escape(route.anchor)}`) || root.querySelector(`#about-${CSS.escape(route.anchor)}`);
        if (el) el.scrollIntoView({ block: 'start' });
      },
    };
  }
  return { render };
})();
