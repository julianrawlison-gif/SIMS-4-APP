import asyncio
from playwright.async_api import async_playwright
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--no-sandbox'])
        for mode in ['desktop', 'web']:
            pg = await b.new_page(viewport={'width': 1100, 'height': 1300}); errs = []
            pg.on('pageerror', lambda e: errs.append(str(e)))
            if mode == 'desktop': await pg.add_init_script(path='/home/claude/s4ms/tests/mock_tauri.js')
            await pg.goto('file:///home/claude/s4ms/ui/index.html')
            if mode == 'desktop':
                await pg.evaluate('window.__seed()'); await pg.wait_for_timeout(300)
                await pg.click('text=Scan my Mods folder')
            else:
                await pg.click('#demo')
            await pg.wait_for_selector('#results:not(.hide)'); await pg.wait_for_timeout(1500)
            bar = lambda: pg.text_content('#selCount')
            print(mode, 'after scan:', await bar())
            await pg.click('#selNone'); print(' cleared:', await bar())
            for tab in ['exact', 'versions', 'merged', 'outdated', 'problems']:
                await pg.click(f'#tabs button[data-tab="{tab}"]'); await pg.wait_for_timeout(150)
                row = await pg.query_selector('#tabBody .selrow')
                if not row: print(' ', tab, 'no row'); continue
                await pg.click('#tabBody [data-selall]'); await pg.wait_for_timeout(150)
                keep_checked = await pg.eval_on_selector_all('#tabBody .item', "els=>{const k=els.filter(e=>e.querySelector('.p-keep'));return k.filter(e=>e.querySelector('input').checked).length+'/'+k.length}")
                print(' ', tab, '|', (await pg.text_content('#tabBody .selrow span')).strip(), '| keep copies ticked:', keep_checked, '|', await bar())
            await pg.click('#tabs button[data-tab="outdated"]'); await pg.wait_for_timeout(150)
            await pg.click('#tabBody [data-selnone]'); await pg.wait_for_timeout(150)
            print('  outdated unselect:', (await pg.text_content('#tabBody .selrow span')).strip(), '|', await bar())
            await pg.click('#tabBody .item input >> nth=0'); await pg.wait_for_timeout(100)
            print('  tick one:', (await pg.text_content('#tabBody .selrow span')).strip())
            await pg.click('#selNone'); await pg.click('#selRec'); await pg.wait_for_timeout(150)
            print('  select recommended:', await bar())
            if mode == 'desktop': await pg.screenshot(path='/tmp/selall.png')
            print('  ERR', errs)
        await b.close()
asyncio.run(main())
