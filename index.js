
import express from "express";
import cors from "cors";
import jwt from "jsonwebtoken";
import "dotenv/config";
import { MongoClient, ObjectId } from "mongodb";

// ==========================================
// 1. INITIAL CONFIGURATION
// ==========================================

const app = express();
const port = process.env.PORT || 8000;

app.use(
  cors({
    origin: process.env.CLIENT_URL
      ? process.env.CLIENT_URL.split(",").map((u) => u.trim())
      : true,
    credentials: true,
  })
);

app.use(express.json());

// ==========================================
// 2. MONGODB CONNECTION
// ==========================================

const JWT_SECRET =
  process.env.JWT_SECRET || "booknook-dev-secret-change-me";

const client = new MongoClient(
  process.env.MONGODB_URI || "mongodb://127.0.0.1:27017"
);

let db;
let booksCollection;
let borrowsCollection;
let dbConnectionPromise;

async function connectToMongoDB() {
  if (!process.env.MONGODB_URI) {
    throw new Error("Missing MONGODB_URI in environment variables.");
  }

  if (!dbConnectionPromise) {
    dbConnectionPromise = client
      .connect()
      .then(() => {
        db = client.db(process.env.DB_NAME || "book-nook");

        booksCollection = db.collection("books");
        borrowsCollection = db.collection("borrows");

        console.log("You successfully connected to MongoDB!");

        return client;
      })
      .catch((error) => {
        dbConnectionPromise = null;
        console.error("MongoDB connection error:", error);
        throw error;
      });
  }

  return dbConnectionPromise;
}

// ==========================================
// 3. DATABASE MIDDLEWARE
// ==========================================

app.use(async (req, res, next) => {
  try {
    await connectToMongoDB();
    next();
  } catch (error) {
    console.error("MongoDB connection failed:", error);

    return res.status(500).json({
      message: "Database connection failed.",
    });
  }
});

// ==========================================
// 4. HELPER FUNCTION
// ==========================================

function isValidObjectId(id) {
  return ObjectId.isValid(id) && String(new ObjectId(id)) === id;
}

// ==========================================
// 5. JWT AUTHENTICATION
// ==========================================

app.post("/api/jwt", (req, res) => {
  const { email, name } = req.body || {};

  if (!email) {
    return res.status(400).json({
      message: "Email is required for token.",
    });
  }

  const token = jwt.sign(
    {
      email: String(email).trim().toLowerCase(),
      name: name || "Reader",
    },
    JWT_SECRET,
    { expiresIn: "7d" }
  );

  return res.json({ token });
});

function verifyJWT(req, res, next) {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({
      message: "Unauthorized: Missing token.",
    });
  }

  const token = authHeader.split(" ")[1];

  jwt.verify(token, JWT_SECRET, (err, decoded) => {
    if (err) {
      return res.status(403).json({
        message: "Forbidden: Invalid token.",
      });
    }

    req.user = decoded;
    next();
  });
}

// ==========================================
// 6. HOME ROUTE
// ==========================================

app.get("/", (req, res) => {
  res.send("BookNook server is running.");
});

// ==========================================
// 7. BOOKS API
// ==========================================

// GET ALL BOOKS
app.get("/books", async (req, res) => {
  try {
    const { limit, sort, email, category, search } = req.query;
    const query = {};

    if (email && String(email).trim() !== "") {
      query.addedByEmail = String(email).trim().toLowerCase();
    }

    if (category && category !== "All") {
      query.category = String(category);
    }

    if (search && String(search).trim() !== "") {
      const regex = new RegExp(String(search).trim(), "i");

      query.$or = [
        { title: regex },
        { author: regex },
      ];
    }

    let cursor = booksCollection.find(query);

    if (sort === "newest") {
      cursor = cursor.sort({
        createdAt: -1,
        _id: -1,
      });
    }

    const parsedLimit = Number(limit);

    if (Number.isFinite(parsedLimit) && parsedLimit > 0) {
      cursor = cursor.limit(Math.floor(parsedLimit));
    }

    const books = await cursor.toArray();

    return res.json(books);
  } catch (error) {
    console.error("GET /books error:", error);

    return res.status(500).json({
      message: "Failed to fetch books.",
    });
  }
});

// GET SINGLE BOOK
app.get("/books/:id", async (req, res) => {
  try {
    const { id } = req.params;

    if (!isValidObjectId(id)) {
      return res.status(400).json({
        message: "Invalid book ID.",
      });
    }

    const book = await booksCollection.findOne({
      _id: new ObjectId(id),
    });

    if (!book) {
      return res.status(404).json({
        message: "Book not found.",
      });
    }

    return res.json(book);
  } catch (error) {
    console.error("GET /books/:id error:", error);

    return res.status(500).json({
      message: "Failed to fetch book details.",
    });
  }
});

// ADD NEW BOOK
app.post("/books", verifyJWT, async (req, res) => {
  try {
    const {
      title,
      author,
      category,
      image,
      description,
      totalCopies,
      addedByName,
      addedByEmail,
    } = req.body;

    const copiesNum = Number(totalCopies);

    if (
      !title ||
      !author ||
      !category ||
      !image ||
      !Number.isFinite(copiesNum) ||
      copiesNum < 1
    ) {
      return res.status(400).json({
        message:
          "Title, author, category, image, and valid total copies (>= 1) are required.",
      });
    }

    const now = new Date();

    const normalizedEmail = (
      addedByEmail || req.user?.email || ""
    )
      .trim()
      .toLowerCase();

    const newBook = {
      title: String(title).trim(),
      author: String(author).trim(),
      category: String(category).trim(),
      image: String(image).trim(),
      description: description
        ? String(description).trim()
        : "",
      totalCopies: Math.floor(copiesNum),
      availableCopies: Math.floor(copiesNum),
      addedByName: addedByName || req.user?.name || "Reader",
      addedByEmail: normalizedEmail,
      addedDate: now.toISOString().split("T")[0],
      createdAt: now,
    };

    const result = await booksCollection.insertOne(newBook);

    return res.status(201).json({
      ...newBook,
      _id: result.insertedId,
    });
  } catch (error) {
    console.error("POST /books error:", error);

    return res.status(500).json({
      message: "Failed to add book.",
    });
  }
});

// UPDATE BOOK
app.patch("/books/:id", verifyJWT, async (req, res) => {
  try {
    const { id } = req.params;

    if (!isValidObjectId(id)) {
      return res.status(400).json({
        message: "Invalid book ID.",
      });
    }

    const existing = await booksCollection.findOne({
      _id: new ObjectId(id),
    });

    if (!existing) {
      return res.status(404).json({
        message: "Book not found.",
      });
    }

    const {
      title,
      author,
      category,
      image,
      description,
      totalCopies,
    } = req.body;

    const updateFields = {
      updatedAt: new Date(),
    };

    if (title !== undefined) {
      updateFields.title = String(title).trim();
    }

    if (author !== undefined) {
      updateFields.author = String(author).trim();
    }

    if (category !== undefined) {
      updateFields.category = String(category).trim();
    }

    if (image !== undefined) {
      updateFields.image = String(image).trim();
    }

    if (description !== undefined) {
      updateFields.description = String(description).trim();
    }

    if (totalCopies !== undefined) {
      const nextTotal = Math.floor(Number(totalCopies));

      if (!Number.isFinite(nextTotal) || nextTotal < 0) {
        return res.status(400).json({
          message: "Invalid total copies.",
        });
      }

      const diff =
        nextTotal - (existing.totalCopies ?? nextTotal);

      updateFields.totalCopies = nextTotal;

      updateFields.availableCopies = Math.max(
        0,
        (existing.availableCopies ?? nextTotal) + diff
      );
    }

    await booksCollection.updateOne(
      { _id: new ObjectId(id) },
      { $set: updateFields }
    );

    const updatedBook = await booksCollection.findOne({
      _id: new ObjectId(id),
    });

    return res.json(updatedBook);
  } catch (error) {
    console.error("PATCH /books/:id error:", error);

    return res.status(500).json({
      message: "Failed to update book.",
    });
  }
});

// DELETE BOOK
app.delete("/books/:id", verifyJWT, async (req, res) => {
  try {
    const { id } = req.params;

    if (!isValidObjectId(id)) {
      return res.status(400).json({
        message: "Invalid book ID.",
      });
    }

    const result = await booksCollection.deleteOne({
      _id: new ObjectId(id),
    });

    if (result.deletedCount === 0) {
      return res.status(404).json({
        message: "Book not found.",
      });
    }

    return res.json({
      message: "Book deleted successfully.",
      id,
    });
  } catch (error) {
    console.error("DELETE /books/:id error:", error);

    return res.status(500).json({
      message: "Failed to delete book.",
    });
  }
});

// ==========================================
// 8. BORROW BOOK API
// ==========================================

// BORROW A BOOK
app.post("/borrows", verifyJWT, async (req, res) => {
  try {
    const { bookId, userEmail, returnDate } = req.body;

    const borrowerEmail = (
      userEmail || req.user?.email || ""
    )
      .trim()
      .toLowerCase();

    if (
      !bookId ||
      !isValidObjectId(bookId) ||
      !borrowerEmail
    ) {
      return res.status(400).json({
        message: "Valid book ID and user email are required.",
      });
    }

    const alreadyBorrowed = await borrowsCollection.findOne({
      bookId: String(bookId),
      userEmail: borrowerEmail,
    });

    if (alreadyBorrowed) {
      return res.status(409).json({
        message:
          "You have already borrowed this book and have not returned it yet.",
      });
    }

    const updatedBook = await booksCollection.findOneAndUpdate(
      {
        _id: new ObjectId(bookId),
        availableCopies: { $gt: 0 },
      },
      {
        $inc: { availableCopies: -1 },
      },
      {
        returnDocument: "after",
      }
    );

    if (!updatedBook) {
      return res.status(400).json({
        message: "This book is currently not available.",
      });
    }

    const now = new Date();

    const defaultReturn = new Date(
      now.getTime() + 7 * 24 * 60 * 60 * 1000
    );

    const borrowRecord = {
      bookId: String(bookId),
      bookTitle: updatedBook.title,
      bookImage: updatedBook.image,
      userEmail: borrowerEmail,
      borrowDate: now.toISOString().split("T")[0],
      returnDate: returnDate
        ? String(returnDate)
        : defaultReturn.toISOString().split("T")[0],
      createdAt: now,
    };

    const insertResult = await borrowsCollection.insertOne(
      borrowRecord
    );

    return res.status(201).json({
      ...borrowRecord,
      _id: insertResult.insertedId,
    });
  } catch (error) {
    console.error("POST /borrows error:", error);

    return res.status(500).json({
      message: "Failed to borrow book.",
    });
  }
});

// GET BORROWED BOOKS
app.get("/borrows", verifyJWT, async (req, res) => {
  try {
    const email = String(
      req.query.email || req.user?.email || ""
    )
      .trim()
      .toLowerCase();

    if (!email) {
      return res.status(400).json({
        message: "User email is required.",
      });
    }

    const borrows = await borrowsCollection
      .find({ userEmail: email })
      .sort({ createdAt: -1 })
      .toArray();

    return res.json(borrows);
  } catch (error) {
    console.error("GET /borrows error:", error);

    return res.status(500).json({
      message: "Failed to fetch borrowed books.",
    });
  }
});

// RETURN BOOK
app.delete("/borrows/:id", verifyJWT, async (req, res) => {
  try {
    const { id } = req.params;

    if (!isValidObjectId(id)) {
      return res.status(400).json({
        message: "Invalid borrow record ID.",
      });
    }

    const borrowRecord = await borrowsCollection.findOne({
      _id: new ObjectId(id),
    });

    if (!borrowRecord) {
      return res.status(404).json({
        message: "Borrow record not found.",
      });
    }

    await borrowsCollection.deleteOne({
      _id: new ObjectId(id),
    });

    if (isValidObjectId(borrowRecord.bookId)) {
      await booksCollection.updateOne(
        { _id: new ObjectId(borrowRecord.bookId) },
        { $inc: { availableCopies: 1 } }
      );
    }

    return res.json({
      message: "Book returned successfully.",
      id,
      bookId: borrowRecord.bookId,
    });
  } catch (error) {
    console.error("DELETE /borrows/:id error:", error);

    return res.status(500).json({
      message: "Failed to return book.",
    });
  }
});

// ==========================================
// 9. LOCAL DEVELOPMENT SERVER
// ==========================================

if (!process.env.VERCEL) {
  connectToMongoDB()
    .then(() => {
      app.listen(port, () => {
        console.log(
          `BookNook server listening on port ${port}`
        );
      });
    })
    .catch((error) => {
      console.error("Failed to start local server:", error);
      process.exit(1);
    });
}

// ==========================================
// 10. VERCEL EXPORT
// ==========================================

export default app;
