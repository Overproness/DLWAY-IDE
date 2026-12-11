// Jupyter notebooks (.ipynb) are read and written by the code the Web Studio uses too, so a notebook behaves the same
// in both (docs/native-port/15 item 5). It lives in the web repository: edit it there (lib/notebook/format.ts), then
// `npm run studio:sync`.
export * from '../../studio/vendor/lib/notebook/format';
