const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const { users, organizations, events, tickets, invitations, forms, formVersions } = require('./data');

const app = express();
const PORT = 3000;
const JWT_SECRET = 'your-256-bit-secret';

app.use(cors());
app.use(bodyParser.json());

// Delay middleware to simulate network latency
app.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  setTimeout(next, 300);
});
app.set('etag', false);

// Helper to wrap responses
const success = (data, message = 'Success') => ({
  status: 'success',
  data,
  message,
});

const error = (message, code = 400) => ({
  status: 'error',
  message,
  code,
});

const nowIso = () => new Date().toISOString();

function nextFormVersionNumber(formId) {
  const versions = formVersions.filter((v) => v.form_id === formId);
  const max = versions.reduce((acc, v) => Math.max(acc, Number(v.version_number || 0)), 0);
  return max + 1;
}

function getFormById(orgId, formId) {
  return forms.find((f) => f.organization_id === orgId && f.id === formId);
}

function getFormVersions(formId) {
  return formVersions
    .filter((v) => v.form_id === formId)
    .slice()
    .sort((a, b) => (a.version_number || 0) - (b.version_number || 0));
}

function getVersionById(formId, versionId) {
  return formVersions.find((v) => v.form_id === formId && v.id === versionId);
}

function summarizeVersion(v) {
  return {
    object: 'form_version',
    id: v.id,
    version_id: v.id,
    event_id: v.event_id ?? null,
    form_id: v.form_id,
    version_number: v.version_number,
    status: v.status,
    published_at: v.published_at ?? null,
    created_at: v.created_at ?? nowIso(),
    updated_at: v.updated_at ?? nowIso(),
  };
}

function toApiPage(versionId, page, eventId) {
  const pageId = page.id || uuidv4();
  const createdAt = page.created_at || nowIso();
  const updatedAt = nowIso();
  const fields = (page.fields || []).map((field) => {
    return {
      object: 'form_field',
      id: field.id || uuidv4(),
      event_id: eventId ?? null,
      page_id: pageId,
      parent_id: field.parent_id ?? null,
      type: field.type,
      label: field.label,
      name: field.name,
      position: field.position,
      conditions: field.conditions ?? {},
      properties: field.properties ?? {},
      validation_rules: field.validation_rules ?? {},
      created_at: field.created_at || createdAt,
      updated_at: updatedAt,
    };
  });

  return {
    object: 'form_page',
    id: pageId,
    event_id: eventId ?? null,
    version_id: versionId,
    order: page.order,
    title: page.title,
    conditions: page.conditions ?? {},
    actions: page.actions ?? [],
    fields,
    created_at: page.created_at || createdAt,
    updated_at: updatedAt,
  };
}

function setSingleActiveVersion(formId, versionId) {
  const versions = formVersions.filter((v) => v.form_id === formId);
  versions.forEach((v) => {
    if (v.id === versionId) return;
    if (v.status === 'published_and_active') v.status = 'published';
    if (v.status === 'active') v.status = 'published';
  });
}

// Mock validation middleware (optional, but good practice if checking token)
const authenticateToken = (req, res, next) => {
  const authHeader = req.headers['authorization'] || req.headers['token'];
  const token = (authHeader && authHeader.split(' ')[1]) || req.headers['token'];
  if (!token) return next();
  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (!err) req.user = user;
    next();
  });
};

app.use(authenticateToken);

// --- Auth Routes ---

app.post('/v1/auth/login', (req, res) => {
  const { email, password } = req.body.data || req.body;
  const user = users.find((u) => u.email === email);
  if (user && password === 'Welcome*123') {
    const token = jwt.sign(
      {
        id: user.id,
        email: user.email,
        role: user.role,
        organizationIds: user.organizationIds,
      },
      JWT_SECRET,
      { expiresIn: '24h' },
    );
    const { id, name, email, profile_picture_url, is_active, created_at, updated_at } = user;
    const userResponse = { id, name, email, profile_picture_url, is_active, created_at, updated_at };

    res.json(
      success({
        user: userResponse,
        token,
      }),
    );
  } else {
    res.status(401).json(error('Invalid credentials'));
  }
});

app.post('/v1/auth/logout', (req, res) => {
  res.json(success({ message: 'Logged out successfully' }, 'Logged out successfully'));
});

// --- Organization Routes ---

app.get('/v1/organizations', (req, res) => {
  res.json(successList(organizations));
});

// Helper to wrap list responses with pagination
const successList = (data, page = 1, perPage = 20) => {
  const total = data.length;
  const lastPage = Math.ceil(total / perPage) || 1;
  const from = total > 0 ? (page - 1) * perPage + 1 : 0;
  const to = Math.min(from + perPage - 1, total);

  return {
    status: 'success',
    data,
    pagination: {
      current_page: page,
      per_page: perPage,
      total,
      last_page: lastPage,
      from,
      to,
    },
  };
};

app.get('/v1/organizations/:orgId/events', (req, res) => {
  const { orgId } = req.params;
  const orgEvents = events.filter((e) => e.organization_id === orgId);
  res.json(successList(orgEvents));
});

app.get('/v1/organizations/:orgId/events/:eventId', (req, res) => {
  const { eventId } = req.params;
  const event = events.find((e) => e.id === eventId);
  if (event) {
    res.json(success(event));
  } else {
    res.status(404).json(error('Event not found', 404));
  }
});

app.post('/v1/organizations/:orgId/events', (req, res) => {
  const { orgId } = req.params;
  const newEvent = {
    object: 'event',
    id: uuidv4(), // Use UUID
    organization_id: orgId,
    organization_name: organizations.find((o) => o.id === orgId)?.name || 'Unknown Org',
    ...req.body.data,
    status: 'draft',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  events.push(newEvent);
  res.json(success(newEvent));
});

app.put('/v1/organizations/:orgId/events/:eventId', (req, res) => {
  const { eventId } = req.params;
  const eventIndex = events.findIndex((e) => e.id === eventId);
  if (eventIndex > -1) {
    events[eventIndex] = { ...events[eventIndex], ...req.body.data, updated_at: new Date().toISOString() };
    res.json(success(events[eventIndex]));
  } else {
    res.status(404).json(error('Event not found', 404));
  }
});

// --- Ticket Routes ---
app.get('/v1/events/:eventId/ticket-definitions', (req, res) => {
  const { eventId } = req.params;
  const eventTickets = tickets.filter((t) => t.event_id === eventId);
  res.json(success(eventTickets));
});

// --- Organization Forms Routes ---

app.get('/v1/organizations/:orgId/forms', (req, res) => {
  const { orgId } = req.params;
  const { event_id } = req.query || {};
  const list = forms
    .filter((f) => f.organization_id === orgId)
    .filter((f) => {
      if (event_id == null || event_id === '' || event_id === 'null') return true;
      return String(f.event_id ?? '') === String(event_id);
    })
    .map((f) => ({
      ...f,
      version_id: f.current_version_id,
      current_version_id: f.current_version_id,
    }));
  res.json(successList(list));
});

app.post('/v1/organizations/:orgId/forms', (req, res) => {
  const { orgId } = req.params;
  const payload = (req.body && (req.body.data || req.body)) || {};

  const formId = uuidv4();
  const versionId = uuidv4();
  const createdAt = nowIso();

  const newForm = {
    object: 'event_form',
    id: formId,
    organization_id: orgId,
    event_id: payload.event_id ?? null,
    title: payload.title || 'Untitled form',
    description: payload.description || '',
    page_mode: payload.page_mode || 'single',
    creator_id: (req.user && req.user.id) || users[0]?.id || 'system',
    created_at: createdAt,
    updated_at: createdAt,
    current_version_id: versionId,
  };
  forms.push(newForm);

  formVersions.push({
    object: 'form_version',
    id: versionId,
    form_id: formId,
    event_id: newForm.event_id,
    version_number: 1,
    status: 'draft',
    published_at: null,
    created_at: createdAt,
    updated_at: createdAt,
    pages: [],
  });

  res.json(
    success(
      {
        ...newForm,
        version_id: newForm.current_version_id,
        current_version_id: newForm.current_version_id,
      },
      'Form created',
    ),
  );
});

app.get('/v1/organizations/:orgId/forms/:formId', (req, res) => {
  const { orgId, formId } = req.params;
  const form = getFormById(orgId, formId);
  if (!form) return res.status(404).json(error('Form not found', 404));

  const versions = getFormVersions(formId);
  const currentVersionId =
    form.current_version_id || versions.find((v) => v.status === 'published_and_active' || v.status === 'active')?.id || versions[0]?.id || null;
  const currentVersion = currentVersionId ? versions.find((v) => v.id === currentVersionId) : null;
  const headStatus = currentVersion?.status || 'draft';
  const headVersionNum = currentVersion?.version_number || versions[0]?.version_number || 0;

  res.json(
    success({
      ...form,
      form_id: form.id,
      version_id: currentVersionId,
      current_version_id: currentVersionId,
      status: headStatus,
      version: headVersionNum,
      submit_button_text: 'Submit',
      next_button_text: 'Next',
      prev_button_text: 'Previous',
      creator_name: users.find((u) => u.id === form.creator_id)?.name || 'System',
      pages: currentVersion?.pages || [],
      versions: versions.map((v) => ({
        version_id: v.id,
        id: v.id,
        version_number: v.version_number,
        status: v.status,
        pages: v.pages || [],
        updated_at: v.updated_at || v.published_at || form.updated_at || form.created_at,
        published_at: v.published_at || undefined,
      })),
    }),
  );
});

app.put('/v1/organizations/:orgId/forms/:formId', (req, res) => {
  const { orgId, formId } = req.params;
  const form = getFormById(orgId, formId);
  if (!form) return res.status(404).json(error('Form not found', 404));

  const payload = (req.body && (req.body.data || req.body)) || {};
  Object.assign(form, {
    title: payload.title ?? form.title,
    description: payload.description ?? form.description,
    page_mode: payload.page_mode ?? form.page_mode,
    event_id: payload.event_id ?? form.event_id,
    updated_at: nowIso(),
  });

  res.json(success(form, 'Form updated'));
});

app.delete('/v1/organizations/:orgId/forms/:formId', (req, res) => {
  const { orgId, formId } = req.params;
  const idx = forms.findIndex((f) => f.organization_id === orgId && f.id === formId);
  if (idx === -1) return res.status(404).json(error('Form not found', 404));
  forms.splice(idx, 1);
  for (let i = formVersions.length - 1; i >= 0; i--) {
    if (formVersions[i].form_id === formId) formVersions.splice(i, 1);
  }
  res.json(success(null, 'Form deleted'));
});

app.get('/v1/organizations/:orgId/forms/:formId/versions', (req, res) => {
  const { orgId, formId } = req.params;
  const form = getFormById(orgId, formId);
  if (!form) return res.status(404).json(error('Form not found', 404));

  const versions = getFormVersions(formId).map(summarizeVersion);
  res.json(successList(versions));
});

app.post('/v1/organizations/:orgId/forms/:formId/versions/:versionId/publish', (req, res) => {
  const { orgId, formId, versionId } = req.params;
  const form = getFormById(orgId, formId);
  if (!form) return res.status(404).json(error('Form not found', 404));
  const version = getVersionById(formId, versionId);
  if (!version) return res.status(404).json(error('Version not found', 404));

  version.status = version.status === 'active' ? 'published_and_active' : 'published';
  version.published_at = nowIso();
  version.updated_at = nowIso();
  form.updated_at = nowIso();

  res.json(success(summarizeVersion(version), 'Form published'));
});

app.post('/v1/organizations/:orgId/forms/:formId/versions/:versionId/activate', (req, res) => {
  const { orgId, formId, versionId } = req.params;
  const form = getFormById(orgId, formId);
  if (!form) return res.status(404).json(error('Form not found', 404));
  const version = getVersionById(formId, versionId);
  if (!version) return res.status(404).json(error('Version not found', 404));

  setSingleActiveVersion(formId, versionId);
  version.status = version.status === 'published' ? 'published_and_active' : 'active';
  version.updated_at = nowIso();
  form.current_version_id = versionId;
  form.updated_at = nowIso();

  res.json(success(summarizeVersion(version), 'Version activated'));
});

app.post('/v1/organizations/:orgId/forms/:formId/versions/:versionId/duplicate', (req, res) => {
  const { orgId, formId, versionId } = req.params;
  const form = getFormById(orgId, formId);
  if (!form) return res.status(404).json(error('Form not found', 404));
  const source = getVersionById(formId, versionId);
  if (!source) return res.status(404).json(error('Version not found', 404));

  const newId = uuidv4();
  const createdAt = nowIso();
  const newVersionNumber = nextFormVersionNumber(formId);
  const clonedPages = (source.pages || [])
    .map((p) => ({
      ...p,
      id: uuidv4(),
      version_id: newId,
      fields: (p.fields || []).map((f) => ({ ...f, id: uuidv4(), page_id: undefined })),
    }))
    .map((p) => toApiPage(newId, p, source.event_id ?? null));

  const newVersion = {
    object: 'form_version',
    id: newId,
    form_id: formId,
    event_id: source.event_id ?? null,
    version_number: newVersionNumber,
    status: 'draft',
    published_at: null,
    created_at: createdAt,
    updated_at: createdAt,
    pages: clonedPages,
  };
  formVersions.push(newVersion);
  form.updated_at = nowIso();

  res.json(success({ ...summarizeVersion(newVersion), version_number: newVersionNumber }, 'Draft version created'));
});

app.post('/v1/organizations/:orgId/forms/:formId/versions/:versionId/pages', (req, res) => {
  const { orgId, formId, versionId } = req.params;
  const form = getFormById(orgId, formId);
  if (!form) return res.status(404).json(error('Form not found', 404));
  const version = getVersionById(formId, versionId);
  if (!version) return res.status(404).json(error('Version not found', 404));

  const payload = req.body || {};
  const pages = payload.data && payload.data.pages ? payload.data.pages : [];
  const createdAt = version.created_at || nowIso();
  const eventId = form.event_id ?? null;

  const apiPages = pages.map((page) => {
    const pageId = uuidv4();
    const fields = (page.fields || []).map((field) => ({
      object: 'form_field',
      id: uuidv4(),
      event_id: eventId,
      page_id: pageId,
      parent_id: field.parent_id ?? null,
      type: field.type,
      label: field.label,
      name: field.name,
      position: field.position,
      conditions: field.conditions ?? {},
      properties: field.properties ?? {},
      validation_rules: field.validation_rules ?? {},
      created_at: createdAt,
      updated_at: nowIso(),
    }));

    return {
      object: 'form_page',
      id: pageId,
      event_id: eventId,
      version_id: versionId,
      order: page.order,
      title: page.title,
      conditions: page.conditions ?? {},
      actions: page.actions ?? [],
      fields,
      created_at: createdAt,
      updated_at: nowIso(),
    };
  });

  version.pages = apiPages;
  version.updated_at = nowIso();
  form.updated_at = nowIso();
  if (!form.current_version_id) form.current_version_id = versionId;

  res.json(success(apiPages, 'Form pages saved'));
});

// --- Global Event Routes ---

app.get('/v1/events', (req, res) => {
  // User events (across all orgs)
  res.json(successList(events));
});

// --- Organization User Routes ---

app.get('/v1/organizations/:orgId/users', (req, res) => {
  const { orgId } = req.params;
  const orgUsers = users.filter((u) => u.organizationIds.includes(orgId));
  res.json(successList(orgUsers));
});

app.get('/v1/organizations/:orgId/users/:userId', (req, res) => {
  const { userId } = req.params;
  const user = users.find((u) => u.id === userId);
  if (user) {
    res.json(success(user));
  } else {
    res.status(404).json(error('User not found', 404));
  }
});

app.post('/v1/organizations/:orgId/users/:userId/activate', (req, res) => {
  const { userId } = req.params;
  const user = users.find((u) => u.id === userId);
  if (user) {
    user.is_active = true;
    res.json(success(user));
  } else {
    res.status(404).json(error('User not found', 404));
  }
});

app.post('/v1/organizations/:orgId/users/:userId/deactivate', (req, res) => {
  const { userId } = req.params;
  const user = users.find((u) => u.id === userId);
  if (user) {
    user.is_active = false;
    res.json(success(user));
  } else {
    res.status(404).json(error('User not found', 404));
  }
});

// --- Invitation Routes ---

app.get('/v1/organizations/:orgId/invitations', (req, res) => {
  const { orgId } = req.params;
  const orgInvitations = invitations.filter((i) => i.organization_id === orgId);
  res.json(successList(orgInvitations));
});

app.post('/v1/organizations/:orgId/invitations', (req, res) => {
  const { orgId } = req.params;
  const { email, name } = req.body.data;
  const newInvitation = {
    id: uuidv4(),
    organization_id: orgId,
    email,
    name,
    status: 'pending',
    invitation_token: uuidv4(),
    created_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
  };
  invitations.push(newInvitation);
  res.json(success(newInvitation));
});

app.post('/v1/organizations/:orgId/invitations/:invitationId/resend', (req, res) => {
  const { invitationId } = req.params;
  const invitation = invitations.find((i) => i.id === invitationId);
  if (invitation) {
    invitation.updated_at = new Date().toISOString();
    res.json(success({ message: 'Invitation resent' }));
  } else {
    res.status(404).json(error('Invitation not found', 404));
  }
});

app.post('/v1/organizations/:orgId/invitations/:invitationId/cancel', (req, res) => {
  const { invitationId } = req.params;
  const index = invitations.findIndex((i) => i.id === invitationId);
  if (index > -1) {
    invitations.splice(index, 1);
    res.json(success({ message: 'Invitation cancelled' }));
  } else {
    res.status(404).json(error('Invitation not found', 404));
  }
});

app.post('/v1/invitations/validate', (req, res) => {
  const { invitation_token } = req.body.data;
  const invitation = invitations.find((i) => i.invitation_token === invitation_token);

  if (invitation) {
    if (new Date(invitation.expires_at) < new Date()) {
      res.status(400).json(error('Invitation expired', 400));
    } else {
      res.json(
        success({
          is_valid: true,
          invitation,
        }),
      );
    }
  } else {
    res.status(404).json(error('Invalid invitation token', 404));
  }
});

app.post('/v1/invitations/accept', (req, res) => {
  const { invitation_token, name, password } = req.body.data;
  const invitationIndex = invitations.findIndex((i) => i.invitation_token === invitation_token);

  if (invitationIndex > -1) {
    const invitation = invitations[invitationIndex];
    const newUser = {
      id: uuidv4(),
      name: name || invitation.name,
      email: invitation.email,
      role: 'user',
      organizationIds: [invitation.organization_id],
      is_active: true,
      createdAt: new Date().toISOString(),
    };
    users.push(newUser);

    // Remove invitation
    invitations.splice(invitationIndex, 1);

    res.json(success({ message: 'Invitation accepted', user: newUser }));
  } else {
    res.status(404).json(error('Invalid invitation token', 404));
  }
});

// --- Event Archive Routes ---

app.post('/v1/organizations/:orgId/events/:eventId/archive', (req, res) => {
  const { eventId } = req.params;
  const event = events.find((e) => e.id === eventId);
  if (event) {
    event.status = 'archived';
    event.is_archived = true;
    res.json(success(event));
  } else {
    res.status(404).json(error('Event not found', 404));
  }
});

app.post('/v1/organizations/:orgId/events/:eventId/unarchive', (req, res) => {
  const { eventId } = req.params;
  const event = events.find((e) => e.id === eventId);
  if (event) {
    event.status = 'draft';
    event.is_archived = false;
    res.json(success(event));
  } else {
    res.status(404).json(error('Event not found', 404));
  }
});

app.listen(PORT, () => {
  console.log(`Mock server running at http://localhost:${PORT}`);
});
