"""Builds the single-file app page from ui-src/ into ui/ (desktop app) and docs/ (GitHub Pages website)."""
import pathlib
root = pathlib.Path(__file__).parent
src = root / 'ui-src'
page = (src / 'template.html').read_text(encoding='utf-8')
page = page.replace('/*CORE*/', (src / 'core.js').read_text(encoding='utf-8'))
page = page.replace('  /*LOGS*/', (src / 'logs-ui.js').read_text(encoding='utf-8'))
page = page.replace('  /*FIX*/', (src / 'troubleshoot.js').read_text(encoding='utf-8'))
page = page.replace('  /*LOT*/', (src / 'lot-ui.js').read_text(encoding='utf-8'))
page = page.replace('  /*DESKTOP*/', (src / 'desktop.js').read_text(encoding='utf-8'))
assert all(t not in page for t in ('/*CORE*/', '/*LOGS*/', '/*FIX*/', '/*LOT*/', '/*DESKTOP*/'))
for out in ('ui', 'docs'):
    (root / out).mkdir(exist_ok=True)
    (root / out / 'index.html').write_text(page, encoding='utf-8')
print('Built ui/index.html and docs/index.html')
