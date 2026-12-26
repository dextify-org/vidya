const SAFE_FIELDS = ["id", "username", "role", "featuredCourse", "deflang"];

const toSafeUser = (user) => {
  if (!user) return null;
  return Object.fromEntries(
    SAFE_FIELDS.filter((field) => user[field] !== undefined).map((field) => [
      field,
      user[field],
    ]),
  );
};

export { toSafeUser };
