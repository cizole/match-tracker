// node dev/build.js   Run after changing the script in index.html. The page refuses to run
// any script whose fingerprint is not listed in its security policy, so this updates it.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const file = path.join(__dirname, '..', 'index.html');
const page = fs.readFileSync(file, 'utf8');
const code = page.match(/<script>([\s\S]*)<\/script>/)[1];
const print = 'sha256-' + crypto.createHash('sha256').update(code).digest('base64');
fs.writeFileSync(file, page.replace(/'sha256-[^']*'/, `'${print}'`));
console.log(print);
