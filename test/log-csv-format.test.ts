import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { load } from './helpers.ts';

// KI-11: repeated labels, header, title, late columns, RFC 4180 escaping, footnotes
const log = await load<typeof import('../src/log/log.ts')>('log/log');
log.format('csv');

test('T-LOG-CSV-REPEATED-LABEL, T-LOG-CSV-ESCAPING, T-LOG-CSV-HEADER-LATE-COLUMN, T-LOG-CSV-CAPTION-MATCH', async () => {
    log.title('T');
    log.table('Page', 'Component', 'Count', 'Size KB');
    log.cell('Page', '/a');
    log.cell('Component', 'x');
    log.cell('Component', 'y');
    log.cell('Count', 2);
    log.cell('Size KB', 42);
    log.cell('Page', '/b');
    log.cell('Late', 'v');
    log.cell('Page', '/c');
    log.cell('Component', 'say "hi", then\r\nleave');
    log.cell('Page', '/d "quoted"');
    log.cell('Count', 7);
    log.cell('Component', 'z');
    log.footnote('note');
    log.cell('Late', 'again');
    log.info('plain, line');
    const [file] = await log.finalize();
    const text = readFileSync(file as string, 'utf8');

    assert.equal(
        text.split('[X]\n')[0],
        [
            '# T',
            'Page,Component,Count,Size KB',
            '/a,"x\ny",2,42',
            '/b,,,',
            '/c,"say ""hi"", then\r\nleave",,',
            '"/d ""quoted""",z note,7,',
            '"plain, line"',
            '',
            '',
        ].join('\n'),
    );
    const errors = (text.split('[X]\n')[1] ?? '').split('\n');
    assert.equal(errors.length, 1, 'a late column is reported once, not per value');
    assert.match(errors[0] as string, /column "Late".*after the header.*log\.table/);
});
