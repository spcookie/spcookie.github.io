'use strict';

const { makeHandler } = require('../lib/stats-server');
const pages = require('../lib/stats-pages.json');

module.exports = makeHandler({ pages });
