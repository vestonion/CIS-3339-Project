// This file contains API endpoints for interacting with the "services" collection of the MongoDB database
const express = require('express');
const router = express.Router();

// import services schema
const { services, events } = require('../models/models');

// Shared Sprint 3 auth helpers (owned by Member 1):
// requireAuth  - valid JWT required (401 otherwise)
// requireRole  - role check after requireAuth (403 otherwise)
// withOrg      - adds the logged-in user's orgId (from the JWT) to a query filter
const { requireAuth, requireRole, withOrg } = require('../auth/authMiddleWare');

// Services and events both store their organization in the "org" field
const ORG_FIELD = 'org';

// Remove fields a request body must never control (record id and organization)
function stripProtectedFields(body) {
  const { _id, org, orgs, ...rest } = body || {};
  return rest;
}

// API endpoint to all services for org
router.get('/', requireAuth, async (req, res, next) => {
  try {
    const data = await services
      .find(withOrg({}, req, ORG_FIELD))
      .sort({ updatedAt: -1 });
    res.json(data);
  } catch (err) {
    next(err);
  }
});

// API endpoint to GET single service by ID
router.get('/id/:id', requireAuth, async (req, res, next) => {
  try {
    const data = await services.findOne(
      withOrg({ _id: req.params.id }, req, ORG_FIELD)
    );
    if (!data) {
      return res.status(404).json({ error: 'Service not found' });
    }
    res.json(data);
  } catch (err) {
    next(err);
  }
});

// API endpoint to GET entries based on search query
router.get('/search', requireAuth, async (req, res, next) => {
  const dbQuery = {};
  switch (req.query.searchBy) {
    case 'name':
      dbQuery.name = { $regex: `${req.query.name}`, $options: 'i' };
      break;
    case 'description':
      dbQuery.description = {
        $regex: `${req.query.description}`,
        $options: 'i'
      };
      break;
    default:
      return res.status(400).json({ error: 'invalid searchBy' });
  }

  try {
    const data = await services.find(withOrg(dbQuery, req, ORG_FIELD));
    res.json(data);
  } catch (err) {
    next(err);
  }
});

// API endpoint to POST new service (editors only). The org always comes from the token.
router.post('/', requireAuth, requireRole('editor'), async (req, res, next) => {
  try {
    const newService = stripProtectedFields(req.body);
    newService.org = req.user.orgId;
    await services.create(newService);
    res.status(200).send('New service created successfully');
  } catch (err) {
    next(err);
  }
});

// API endpoint to PUT -> update service (editors only)
// Filter by id AND org so another org's service behaves as not found.
// org/orgs in the body are ignored so a service can't be moved to another org.
router.put(
  '/update/:id',
  requireAuth,
  requireRole('editor'),
  async (req, res, next) => {
    try {
      const data = await services.findOneAndUpdate(
        withOrg({ _id: req.params.id }, req, ORG_FIELD),
        stripProtectedFields(req.body),
        { runValidators: true }
      );
      if (!data) {
        return res.status(404).json({ error: 'Service not found' });
      }
      res.status(201).send('Service updated successfully');
    } catch (err) {
      next(err);
    }
  }
);

// API endpoint to hard DELETE service by ID (editors only)
router.delete('/:id', requireAuth, requireRole('editor'), async (req, res, next) => {
  try {
    const serviceFilter = withOrg({ _id: req.params.id }, req, ORG_FIELD);

    const service = await services.findOne(serviceFilter);
    if (!service) {
      return res.status(404).json({ error: 'Service not found' });
    }

    // only delete service if no events in this org are using that service
    const serviceEvents = await events.find(
      withOrg({ services: req.params.id }, req, ORG_FIELD)
    );
    if (serviceEvents.length !== 0) {
      return res.status(400).json({
        error: 'Service can not be deleted since it is being used by events.'
      });
    }

    const deleted = await services.findOneAndDelete(serviceFilter);
    if (!deleted) {
      return res.status(404).json({ error: 'Service not found' });
    }
    res.status(200).send('Service deleted successfully');
  } catch (err) {
    next(err);
  }
});

module.exports = router;
