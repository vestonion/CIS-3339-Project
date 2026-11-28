// This file stores all the API endpoints for making calls to the "clients" collection in the MongoDB database

// Import functionalities
const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();

// Shared Sprint 3 auth helpers (owned by Member 1):
// requireAuth  - valid JWT required (401 otherwise)
// requireRole  - role check after requireAuth (403 otherwise)
// withOrg      - adds the logged-in user's orgId (from the JWT) to a query filter
const { requireAuth, requireRole, withOrg } = require('../auth/authMiddleWare');

// importing data model schemas
const { clients, events } = require('../models/models');

// Clients store their organizations in the "orgs" array field.
// Events store their organization in the "org" field.
const CLIENT_ORG_FIELD = 'orgs';
const EVENT_ORG_FIELD = 'org';

// Remove fields a request body must never control (record id and organization)
function stripProtectedFields(body) {
  const { _id, org, orgs, ...rest } = body || {};
  return rest;
}

// API Endpoint to Get all clients for the logged-in org
router.get('/', requireAuth, async (req, res, next) => {
  try {
    const data = await clients.find(withOrg({}, req, CLIENT_ORG_FIELD));
    res.json(data);
  } catch (err) {
    next(err);
  }
});

// GET clients by zip code for dashboard (only the logged-in org's clients)
// Defined before /id/:id-style routes so "byzip" is never treated as an id.
router.get('/byzip', requireAuth, async (req, res, next) => {
  try {
    // aggregate() does not cast types, so convert the trusted orgId to an ObjectId here
    const orgMatch = withOrg({}, req, CLIENT_ORG_FIELD);
    orgMatch[CLIENT_ORG_FIELD] = new mongoose.Types.ObjectId(orgMatch[CLIENT_ORG_FIELD]);

    const data = await clients.aggregate([
      {
        $match: {
          ...orgMatch,
          'address.zip': { $exists: true, $ne: '' }
        }
      },
      {
        $group: {
          _id: '$address.zip',
          count: { $sum: 1 }
        }
      }
    ]);
    res.json(data);
  } catch (err) {
    next(err);
  }
});

// API endpoint to GET single client by ID
router.get('/id/:id', requireAuth, async (req, res, next) => {
  try {
    const data = await clients.findOne(
      withOrg({ _id: req.params.id }, req, CLIENT_ORG_FIELD)
    );
    if (!data) {
      return res.status(404).json({ error: 'Client not found' });
    }
    res.json(data);
  } catch (err) {
    next(err);
  }
});

// API endpoint to GET entries based on search query
// Ex: '...?firstName=Bob&lastName=&searchBy=name'
router.get('/search', requireAuth, async (req, res, next) => {
  const queryArray = [];
  const regexOptions = 'i';

  switch (req.query.searchBy) {
    case 'name':
      if (req.query.firstName) {
        const firstNameRegex = new RegExp(
          `.*${req.query.firstName}.*`,
          regexOptions
        );
        queryArray.push({ firstName: { $regex: firstNameRegex } });
      }
      if (req.query.lastName) {
        const lastNameRegex = new RegExp(
          `.*${req.query.lastName}.*`,
          regexOptions
        );
        queryArray.push({ lastName: { $regex: lastNameRegex } });
      }
      break;
    case 'number':
      if (req.query.phoneNumber) {
        const phoneNumberRegex = new RegExp(
          `.*${req.query.phoneNumber}.*`,
          regexOptions
        );
        queryArray.push({
          'phoneNumber.primary': { $regex: phoneNumberRegex }
        });
      }
      break;
    default:
      return res.status(400).json({ error: 'invalid searchBy' });
  }

  try {
    // $and with an empty array is rejected by MongoDB, so only add it when needed
    const filter = queryArray.length ? { $and: queryArray } : {};
    const data = await clients.find(withOrg(filter, req, CLIENT_ORG_FIELD));
    res.json(data);
  } catch (err) {
    next(err);
  }
});

// POST create new client (editors only). The org always comes from the token.
router.post('/', requireAuth, requireRole('editor'), async (req, res, next) => {
  try {
    const newClient = stripProtectedFields(req.body);
    newClient.orgs = [req.user.orgId];
    await clients.create(newClient);
    res.status(200).send('New client created successfully');
  } catch (err) {
    next(err);
  }
});

// API endpoint to PUT update client (editors only)
// Filter by id AND org so another org's client behaves as not found.
// org/orgs in the body are ignored so a client can't be moved to another org.
router.put(
  '/update/:id',
  requireAuth,
  requireRole('editor'),
  async (req, res, next) => {
    try {
      const data = await clients.findOneAndUpdate(
        withOrg({ _id: req.params.id }, req, CLIENT_ORG_FIELD),
        stripProtectedFields(req.body),
        { runValidators: true }
      );
      if (!data) {
        return res.status(404).json({ error: 'Client not found' });
      }
      res.status(201).send('Client updated successfully');
    } catch (err) {
      next(err);
    }
  }
);

// API endpoint to hard delete client by ID (editors only),
// can only be done if client is not signed up for events
router.delete('/:id', requireAuth, requireRole('editor'), async (req, res, next) => {
  try {
    const clientFilter = withOrg({ _id: req.params.id }, req, CLIENT_ORG_FIELD);

    const client = await clients.findOne(clientFilter);
    if (!client) {
      return res.status(404).json({ error: 'Client not found' });
    }

    // only delete client if they are not signed up for any event in this org
    const clientEvents = await events.find(
      withOrg({ attendees: req.params.id }, req, EVENT_ORG_FIELD)
    );
    if (clientEvents.length !== 0) {
      return res
        .status(406)
        .json({ error: "Client is signed up for events and can't be deleted." });
    }

    const deleted = await clients.findOneAndDelete(clientFilter);
    if (!deleted) {
      return res.status(404).json({ error: 'Client not found' });
    }
    res.status(200).send('Client deleted successfully');
  } catch (err) {
    next(err);
  }
});

module.exports = router;
