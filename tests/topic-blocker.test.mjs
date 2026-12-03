import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { chromium } from 'playwright';

const source = readFileSync(new URL('../LDStatusPro.user.js', import.meta.url), 'utf8');
const blockerStart = source.indexOf('        const TOPIC_ITEM_SELECTOR =');
const blockerEnd = source.indexOf('        // ==================== 话题导出器 ====================', blockerStart);
assert.ok(blockerStart > 0 && blockerEnd > blockerStart, 'topic blocker source not found');

const blockerSource = `${source.slice(blockerStart, blockerEnd)}
window.TopicListBlocker = TopicListBlocker;`;
const cssStart = source.indexOf('    .ldsp-topic-block-delete{');
const cssEnd = source.indexOf('    .ldsp-user{', cssStart);
assert.ok(cssStart > 0 && cssEnd > cssStart, 'topic blocker styles not found');
const blockerCss = source.slice(cssStart, cssEnd);

function resolveChromiumPath() {
    return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
        || process.env.CHROME_BIN
        || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'].find(existsSync)
        || undefined;
}

test('topic blocker matches tags and title keywords, applies all modes, and handles dynamic lists', async t => {
    const browser = await chromium.launch({
        executablePath: resolveChromiumPath(),
        args: ['--no-sandbox']
    });
    t.after(() => browser.close());

    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setContent(`<!doctype html>
        <html>
        <head><style>
            :root { --txt-mut: #667085; --bg-el: #eef2f6; }
            ${blockerCss}
        </style></head>
        <body>
            <table><tbody>
                <tr id="tagged" class="topic-list-item">
                    <td class="main-link"><a class="title raw-topic-link" href="/t/tagged/1">Tagged topic</a></td>
                    <td><a class="discourse-tag" href="/tag/News/1">News</a></td>
                </tr>
                <tr id="keyword" class="topic-list-item">
                    <td class="main-link"><a class="title raw-topic-link" href="/t/keyword/2">A SeCrEt title appears here</a></td>
                </tr>
                <tr id="clean" class="topic-list-item">
                    <td class="main-link"><a class="title raw-topic-link" href="/t/clean/3">Clean topic</a></td>
                </tr>
            </tbody></table>
        </body>
        </html>`);

    await page.evaluate(({ code }) => {
        window.Logger = { warn: (...args) => console.warn(...args) };
        const values = new Map();
        const storage = {
            getGlobal: (key, fallback) => values.has(key) ? values.get(key) : fallback,
            setGlobalNow: (key, value) => values.set(key, value)
        };
        eval(code);
        window.storageValues = values;
        window.topicBlocker = new window.TopicListBlocker(storage);
        window.topicBlocker.start();
    }, { code: blockerSource });

    assert.equal(await page.evaluate(() => window.topicBlocker.mode), 'strike');
    assert.deepEqual(await page.evaluate(() => [window.topicBlocker.tags, window.topicBlocker.keywords]), [[], []]);

    const addedTags = await page.evaluate(() => window.topicBlocker.addRules('tags', '#news, 求助\nNEWS'));
    const addedKeywords = await page.evaluate(() => window.topicBlocker.addRules('keywords', 'secret\nsecret'));
    assert.equal(addedTags, 2);
    assert.equal(addedKeywords, 1);
    assert.deepEqual(await page.evaluate(() => window.storageValues.get('blockedTopicTags')), ['news', '求助']);
    assert.deepEqual(await page.evaluate(() => window.storageValues.get('blockedTitleKeywords')), ['secret']);

    await page.waitForFunction(() => {
        const tagged = document.querySelector('#tagged');
        const keyword = document.querySelector('#keyword');
        return tagged?.dataset.ldspBlockMode === 'strike'
            && keyword?.dataset.ldspBlockMode === 'strike'
            && !document.querySelector('#clean')?.classList.contains('ldsp-topic-blocked');
    });
    assert.equal(await page.locator('#tagged').getAttribute('data-ldsp-block-reason'), 'tag');
    assert.equal(await page.locator('#keyword').getAttribute('data-ldsp-block-reason'), 'keyword');
    assert.match(await page.locator('#keyword .ldsp-topic-block-title').evaluate(el => getComputedStyle(el).textDecorationLine), /line-through/);

    await page.evaluate(() => window.topicBlocker.setMode('mosaic'));
    await page.waitForFunction(() => document.querySelector('#tagged')?.classList.contains('ldsp-topic-block-mosaic'));
    assert.equal(await page.locator('#tagged').getAttribute('data-ldsp-block-mode'), 'mosaic');
    assert.equal(await page.locator('#tagged .ldsp-topic-block-title').evaluate(el => getComputedStyle(el).color), 'rgba(0, 0, 0, 0)');
    assert.match(
        await page.locator('#tagged .ldsp-topic-block-title').evaluate(el => getComputedStyle(el, '::after').backgroundImage),
        /repeating-conic-gradient/
    );

    await page.evaluate(() => window.topicBlocker.setMode('delete'));
    await page.waitForFunction(() => document.querySelector('#tagged')?.classList.contains('ldsp-topic-block-delete'));
    assert.equal(await page.locator('#tagged').evaluate(el => getComputedStyle(el).display), 'none');
    assert.equal(await page.locator('#tagged').getAttribute('aria-hidden'), 'true');

    assert.equal(await page.evaluate(() => window.topicBlocker.removeRule('keywords', 'SECRET')), true);
    await page.waitForFunction(() => !document.querySelector('#keyword')?.classList.contains('ldsp-topic-blocked'));
    assert.equal(await page.locator('#keyword').evaluate(el => getComputedStyle(el).display), 'table-row');
    assert.equal(await page.locator('#keyword').getAttribute('aria-hidden'), null);

    await page.evaluate(() => {
        document.querySelector('tbody').insertAdjacentHTML('beforeend', `
            <tr id="dynamic" class="topic-list-item">
                <td class="main-link"><a class="title raw-topic-link" href="/t/dynamic/4">Dynamic topic</a></td>
                <td><a class="discourse-tag" data-tag-name="news">News</a></td>
            </tr>`);
    });
    await page.waitForFunction(() => document.querySelector('#dynamic')?.dataset.ldspBlockMode === 'delete');

    await page.evaluate(() => window.topicBlocker.destroy());
    assert.equal(await page.locator('#dynamic').evaluate(el => el.classList.contains('ldsp-topic-blocked')), false);
    assert.deepEqual(errors, []);
});
