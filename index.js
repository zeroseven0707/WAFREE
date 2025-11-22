// index.js (c:\IAM V2\wafree\index.js)
require('dotenv').config();
const express = require('express');
const routes = require('./route');

const app = express();
app.use(express.json());
app.use(routes);



const port = process.env.PORT || 3000;
app.listen(port, () => {
  console.log(`WA API listening on port ${port}`);
});