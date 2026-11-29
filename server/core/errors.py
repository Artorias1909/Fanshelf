"""Error classes the HTTP server maps to status codes.

``ValueError``/``TypeError`` → 400 (invalid input), ``NotFound`` → 404, anything else → 500.
``NotFound`` is deliberately its own class (not ``LookupError``) so that an accidental ``KeyError``
in the code shows up as a 500 instead of being swallowed as "not found".

Errors a user can run into carry a stable ``code`` (e.g. ``shelf_exists``). The server sends it as
``{"error": message, "code": code}`` and the interface shows its own translated text for it
(i18n key ``err.<code>``), so messages appear in the interface language.
"""


class NotFound(Exception):
    """The requested object does not exist."""

    def __init__(self, message="not found", code=None):
        super().__init__(message)
        self.code = code


class InputError(ValueError):
    """Invalid input with a stable ``code`` for the interface."""

    def __init__(self, message, code=None):
        super().__init__(message)
        self.code = code
