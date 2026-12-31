import asyncio
from playwright.async_api import async_playwright
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--no-sandbox'])
        pg = await b.new_page(viewport={'width': 1100, 'height': 1100}); errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto('file:///home/claude/s4ms/ui/index.html'); await pg.click('#demo')
        await pg.wait_for_selector('#results:not(.hide)'); await pg.wait_for_timeout(1200)
        await pg.click('#selNone'); await pg.click('#tabs button[data-tab="conflicts"]'); await pg.wait_for_timeout(150)
        await pg.click('[data-selolder]'); await pg.wait_for_timeout(150)
        print('older:', (await pg.text_content('#tabBody .selrow span')).strip(), '|', await pg.text_content('#selCount'))
        await pg.click('#tabBody [data-selall]'); await pg.wait_for_timeout(150)
        print('all:', (await pg.text_content('#tabBody .selrow span')).strip(), '|', await pg.text_content('#selCount'))
        await pg.click('#tabBody .item input >> nth=0'); await pg.wait_for_timeout(100)
        print('untick one:', (await pg.text_content('#tabBody .selrow span')).strip())
        await pg.screenshot(path='/tmp/conf.png'); print('ERR', errs); await b.close()
asyncio.run(main())
