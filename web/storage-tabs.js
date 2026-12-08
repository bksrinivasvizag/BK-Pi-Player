(() => {
  const menu = document.getElementById('storageMenu');
  const allTabs = [...menu.querySelectorAll('[role="tab"]')];
  const shown = () => allTabs.filter(t => !t.hidden);              // (a tab can be hidden: the Slideshow screen has no Library folders)
  function select(tab) {
    const tabs = allTabs;
    for (const item of tabs) {
      const active = item === tab;
      item.setAttribute('aria-selected', String(active));
      item.tabIndex = active ? 0 : -1;
      document.getElementById(item.getAttribute('aria-controls')).hidden = !active;
    }
  }
  for (const tab of allTabs) {
    tab.addEventListener('click', () => select(tab));
    tab.addEventListener('keydown', event => {
      const tabs = shown(), index = tabs.indexOf(tab);
      const target = {
        ArrowLeft: (index + tabs.length - 1) % tabs.length,
        ArrowRight: (index + 1) % tabs.length,
        Home: 0, End: tabs.length - 1,
      }[event.key];
      if (target === undefined) return;
      event.preventDefault();
      select(tabs[target]);
      tabs[target].focus();
    });
  }
})();
