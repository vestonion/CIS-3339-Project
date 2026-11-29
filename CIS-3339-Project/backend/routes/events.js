// This file contains API endpoints for interacting with the "events" collection in the MongoDB database
const express = require("express");
const router = express.Router();

const { requireAuth, requireRole, withOrg } =
  require("../auth/authMiddleWare");

const { events, clients, services } = require("../models/models");

const editorOnly = [requireAuth, requireRole("editor")];

async function servicesBelongToOrg(serviceIds, req) {
  if (!Array.isArray(serviceIds)) return false;
  if (serviceIds.length === 0) return true;

  const matchingCount = await services.countDocuments(
    withOrg({ _id: { $in: serviceIds } }, req)
  );

  return matchingCount === new Set(serviceIds.map(String)).size;
}
// API endpoint to get all events for org
router.get("/", requireAuth, (req, res, next) => {
  events
    .find(withOrg({}, req), (error, data) => {
      if (error) {
        return next(error);
      } else {
        return res.json(data);
      }
    })
    // sort by date descending
    .sort({ date: -1 });
});

// API endpoint to GET single event by ID
router.get("/id/:id", requireAuth, (req, res, next) => {
  events.findOne(withOrg({ _id: req.params.id }, req), (error, data) => {
    if (error) {
      return next(error);
    } else if (!data) {
      res.status(404).json({ error: "Event not found" });
    } else {
      res.json(data);
    }
  });
});

// API endpoint to GET events based on search query
// Ex: '...?name=Food&searchBy=name'
router.get("/search/", requireAuth, (req, res, next) => {
  const dbQuery = withOrg({}, req);
  switch (req.query.searchBy) {
    case "name":
      dbQuery.name = { $regex: `${req.query.name}`, $options: "i" };
      break;
    case "date":
      dbQuery.date = req.query.eventDate;
      break;
    default:
      return res.status(400).json({ error: "Invalid searchBy" });
  }
  events.find(dbQuery, (error, data) => {
    if (error) {
      return next(error);
    } else {
      res.json(data);
    }
  });
});

// API endpoint to GET events for which a client is signed up
router.get("/client/:id", requireAuth, async (req, res, next) => {
  try {
    const client = await clients.findOne(
      withOrg({ _id: req.params.id }, req, "orgs")
    );

    if (!client) {
      return res.status(404).json({ error: "Client not found" });
    }

    const data = await events.find(
      withOrg({ attendees: req.params.id }, req)
    );

    res.json(data);
  } catch (error) {
    next(error);
  }
});

// API endpoint to GET events for which a client is not signed up
router.get(
  "/client/:id/not-registered",
  requireAuth,
  async (req, res, next) => {
    try {
      const client = await clients.findOne(
        withOrg({ _id: req.params.id }, req, "orgs")
      );

      if (!client) {
        return res.status(404).json({ error: "Client not found" });
      }

      const eventsNotRegistered = await events.find(
        withOrg(
          { attendees: { $nin: [req.params.id] } },
          req
        )
      );

      res.json(eventsNotRegistered);
    } catch (error) {
      next(error);
    }
  }
);

// API endpoint to GET attendee details for an event
router.get("/attendees/:id", requireAuth, (req, res, next) => {
  events.findOne(
    withOrg({ _id: req.params.id }, req),
    (error, event) => {
      if (error) {
        return next(error);
      }

      if (!event) {
        return res.status(404).json({ error: "Event not found" });
      }

      const attendeeIds = event.attendees.map((attendee) =>
        attendee.toString()
      );

      clients.find(
        withOrg({ _id: { $in: attendeeIds } }, req, "orgs"),
        (error, attendeeDetails) => {
          if (error) {
            return next(error);
          }

          res.json(attendeeDetails);
        }
      );
    }
  );
});

// API endpoint to GET all events for a given service
router.get("/service/:id", requireAuth, async (req, res, next) => {
  try {
    const service = await services.findOne(
      withOrg({ _id: req.params.id }, req)
    );

    if (!service) {
      return res.status(404).json({ error: "Service not found" });
    }

    const eventsWithService = await events
      .find(
        withOrg(
          { services: { $in: [req.params.id] } },
          req
        )
      )
      .select({ _id: 1, name: 1, date: 1, address: { line1: 1 } })
      .lean();

    res.json(eventsWithService);
  } catch (error) {
    next(error);
  }
});
// API endpoint to POST new event
router.post("/", editorOnly, async (req, res, next) => {
  try {
    const body = req.body || {};
    const serviceIds = body.services || [];

    if (!Array.isArray(serviceIds)) {
      return res.status(400).json({ error: "Services must be an array" });
    }

    if (!(await servicesBelongToOrg(serviceIds, req))) {
      return res.status(404).json({ error: "Service not found" });
    }

    const { org, attendees, _id, ...newEvent } = body;

    await events.create({
      ...newEvent,
      org: req.user.orgId,
      attendees: []
    });

    res.status(200).send("New event created successfully");
  } catch (error) {
    next(error);
  }
});

// API endpoint to PUT -> update event
router.put("/update/:id", editorOnly, async (req, res, next) => {
  try {
    const body = req.body || {};

    if (body.services !== undefined) {
      if (!Array.isArray(body.services)) {
        return res.status(400).json({ error: "Services must be an array" });
      }

      if (!(await servicesBelongToOrg(body.services, req))) {
        return res.status(404).json({ error: "Service not found" });
      }
    }

    const { org, attendees, _id, ...changes } = body;

    const event = await events.findOneAndUpdate(
      withOrg({ _id: req.params.id }, req),
      { $set: changes },
      { runValidators: true }
    );

    if (!event) {
      return res.status(404).json({ error: "Event not found" });
    }

    res.status(200).send("Event updated successfully");
  } catch (error) {
    next(error);
  }
});

// API endpoint to PUT -> add attendee to event
router.put("/register", editorOnly, async (req, res, next) => {
  try {
    const event = await events.findOne(
      withOrg({ _id: req.query.event }, req)
    );

    const client = await clients.findOne(
      withOrg({ _id: req.query.client }, req, "orgs")
    );

    if (!event || !client) {
      return res.status(404).json({ error: "Event or client not found" });
    }

    if (event.attendees.some((id) => id.equals(client._id))) {
      return res.status(200).json({ message: "Already registered" });
    }

    const updatedEvent = await events.findOneAndUpdate(
      withOrg(
        { _id: event._id, attendees: { $ne: client._id } },
        req
      ),
      { $addToSet: { attendees: client._id } },
      { new: true }
    );

    if (!updatedEvent) {
      return res.status(200).json({ message: "Already registered" });
    }

    res.json(updatedEvent);
  } catch (error) {
    next(error);
  }
});
// API endpoint to PUT -> remove attendee from event
router.put("/deregister", editorOnly, async (req, res, next) => {
  try {
    const event = await events.findOne(
      withOrg({ _id: req.query.event }, req)
    );

    const client = await clients.findOne(
      withOrg({ _id: req.query.client }, req, "orgs")
    );

    if (!event || !client) {
      return res.status(404).json({ error: "Event or client not found" });
    }

    if (!event.attendees.some((id) => id.equals(client._id))) {
      return res.status(200).json({ message: "Not registered" });
    }

    const updatedEvent = await events.findOneAndUpdate(
      withOrg({ _id: event._id, attendees: client._id }, req),
      { $pull: { attendees: client._id } },
      { new: true }
    );

    if (!updatedEvent) {
      return res.status(200).json({ message: "Not registered" });
    }

    res.status(200).json(updatedEvent);
  } catch (error) {
    next(error);
  }
});
// API endpoint to hard DELETE event by ID
router.delete("/:id", editorOnly, (req, res, next) => {
  events.findOne(
    withOrg({ _id: req.params.id }, req),
    (error, event) => {
      if (error) {
        return next(error);
      }

      if (!event) {
        return res.status(404).json({ error: "Event not found" });
      }

      if (event.attendees.length > 0) {
        return res.status(400).json({
          error: "Event has attendees and can't be deleted."
        });
      }

      events.findOneAndDelete(
        withOrg(
          { _id: req.params.id, attendees: { $size: 0 } },
          req
        ),
        (error, deletedEvent) => {
          if (error) {
            return next(error);
          }

          if (!deletedEvent) {
            return res.status(400).json({
              error: "Event has attendees and can't be deleted."
            });
          }

          res.status(200).send("Event deleted successfully");
        }
      );
    }
  );
});

// GET event attendance for the past two months for dashboard
router.get("/attendance", requireAuth, (req, res, next) => {
  const twoMonthsAgo = new Date();
  twoMonthsAgo.setMonth(twoMonthsAgo.getMonth() - 2);

  events
    .find(
      withOrg({ date: { $gte: twoMonthsAgo } }, req),
      (error, data) => {
        if (error) {
          return next(error);
        }

        res.json(data);
      }
    )
    .sort({ date: 1 });
});

module.exports = router;
