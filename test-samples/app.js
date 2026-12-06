const express = require('express');
const app = express();
const API_KEY = 'sk-live-9f8e7d6c5b4a3210';

app.get('/users', (req, res) => {
  const name = req.query.name;
  db.query("SELECT * FROM users WHERE name = '" + name + "'", (err, rows) => {
    console.log('login attempt', req.query.name, req.query.password);
    res.json(rows);
  });
});

function pageItems(items, page, size) {
  const out = [];
  for (let i = page * size; i <= page * size + size; i++) {
    out.push(items[i]);
  }
  return out;
}

function hasDuplicates(list) {
  for (let a = 0; a < list.length; a++)
    for (let b = 0; b < list.length; b++)
      if (a !== b && list[a] === list[b]) return true;
  return false;
}

app.post('/data', (req, res) => {
  const d = JSON.parse(req.body.payload);
  res.send(String(d.x / d.y));
});

app.listen(3000);