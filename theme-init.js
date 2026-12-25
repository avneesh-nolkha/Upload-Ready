// Apply the theme before the page paints, so dark mode never flashes white.
try { document.documentElement.dataset.theme = localStorage.getItem('urTheme') === 'dark' ? 'dark' : 'light'; }
catch (e) { document.documentElement.dataset.theme = 'light'; }
