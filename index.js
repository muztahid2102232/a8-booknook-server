import express from "express";
import cors from "cors";
import "dotenv/config";
import { MongoClient, ObjectId } from "mongodb";
import { jwtVerify, createRemoteJWKSet } from "jose";

const app = express();
const port = process.env.PORT || 5000;

app.use(express.json());
app.use(cors());


const client = new MongoClient(
  `mongodb://${process.env.MONGODB_USER}:${process.env.MONGODB_PASS}@ac-vs9p2u4-shard-00-00.eslwacu.mongodb.net:27017,ac-vs9p2u4-shard-00-01.eslwacu.mongodb.net:27017,ac-vs9p2u4-shard-00-02.eslwacu.mongodb.net:27017/?ssl=true&replicaSet=atlas-12nm8i-shard-0&authSource=admin`,
);
// export async function connectToMongoDB() {
//   try {
//     await client.connect();
//     console.log("You successfully connected to MongoDB!");
//     return client;
//   } catch (err) {
//     console.dir(err);
//   }
// }

// const connectedClient = await connectToMongoDB();

const db = client.db("booknook");
const booksCollection = db.collection("books");
const borrowsCollection = db.collection("borrows");

// Prevent the same user from borrowing the same book twice at the same time.
// try {
//   await borrowsCollection.createIndex(
//     { bookId: 1, userEmail: 1 },
//     { unique: true },
//   );
// } catch (err) {
//   console.error("Could not ensure borrows unique index:", err?.message || err);
// }


const verifyToken = async (req, res, next) => {
  try {
    const authHeader = req?.headers?.authorization;
    console.log("Incoming headers:", req.headers);
    console.log("Authorization:", req.headers.authorization);

    if (!authHeader) {
      return res.status(401).json({ error: "No authorization header provided." });
    }

    const token = authHeader.split(" ")[1];
    console.log(token); // Log the token for debugging
    if (!token) {
      return res.status(401).json({ error: "Invalid authorization header." });
    }

    const JWKS = createRemoteJWKSet(new URL(`${process.env.CLIENT_URL}/api/auth/jwks`));
    const { payload } = await jwtVerify(token, JWKS);
    console.log(payload); // Log the payload for debugging  ;

    req.user = payload;
    next();
  } catch (err) {
    return res.status(401).json({ error: "Invalid or expired token." });
  }
};

app.post("/books", verifyToken, async (req, res) => {
  try {
    const {
      title,
      author,
      category,
      image,
      description,
      totalCopies,
      userName,
      userEmail,
    } = req.body;

    const copies = Number(totalCopies);
    if (!Number.isInteger(copies) || copies < 1) {
      return res
        .status(400)
        .json({ error: "Total copies must be at least 1." });
    }

    const book = {
      title,
      author,
      category,
      image,
      description,
      totalCopies: copies,
      availableCopies: copies,
      userName,
      userEmail,
      createdAt: new Date(),
    };

    const result = await booksCollection.insertOne(book);
    res.status(201).json(result);
  } catch (err) {
    res.status(500).json({ error: "Could not add the book." });
  }
});

app.get("/books",  async (req, res) => {
  const result = await booksCollection.find({}).toArray();
  res.send(result);
});

app.get("/book/:id",verifyToken, async (req, res) => {
  const { id } = req.params;
  if (!ObjectId.isValid(id)) {
    return res.status(400).json({ error: "Invalid book id." });
  }

  const book = await booksCollection.findOne({ _id: new ObjectId(id) });
  if (!book) {
    return res.status(404).json({ error: "Book not found." });
  }
  res.json(book);
});

app.get("/books/:email", verifyToken, async (req, res) => {
  const email = req.params.email; 
  const result = await booksCollection.find({ userEmail: email }).toArray();
  console.log(result);
  res.json(result);
});

app.get("/",(req,res)=>{
    res.send("api is coming");
})


// Update
app.patch("/books/:id", verifyToken, async (req, res) => {
  const { id } = req.params;
  if (!ObjectId.isValid(id)) {
    return res.status(400).json({ error: "Invalid book id." });
  }

  const { title, author, category, description, image, userEmail } = req.body;

  const result = await booksCollection.updateOne(
    { _id: new ObjectId(id), userEmail },
    { $set: { title, author, category, description, image,

      //  updatedAt: new Date()
      
      } }
  );

  if (result.matchedCount === 0) {
    return res.status(404).json({ error: "Book not found, or it isn't yours." });
  }
  res.json({ success: true });
});

// Delete
app.delete("/books/:id", verifyToken, async (req, res) => {
  const { id } = req.params;
  if (!ObjectId.isValid(id)) {
    return res.status(400).json({ error: "Invalid book id." });
  }

  const { userEmail } = req.body;
  const result = await booksCollection.deleteOne({
    _id: new ObjectId(id),
    userEmail,
  });

  if (result.deletedCount === 0) {
    return res.status(404).json({ error: "Book not found, or it isn't yours." });
  }
  res.json({ success: true });
});

app.post("/borrows", verifyToken, async (req, res) => {
  try {
    console.log("Borrow request body:", req.body); // Log the request body for debugging
    const { bookId, bookTitle, bookImage } = req.body;
    const userEmail = req.user?.email || req.body.userEmail;

    if (!bookId || !bookTitle || !userEmail) {
      return res.status(400).json({ error: "Missing borrow information." });
    }
    if (!ObjectId.isValid(bookId)) {
      return res.status(400).json({ error: "Invalid book id." });
    }

    // 1. Has this user already borrowed this book?
    const existing = await borrowsCollection.findOne({ bookId, userEmail });
    if (existing) {
      return res.status(409).json({
        code: "ALREADY_BORROWED",
        error: "You have already borrowed this book.",
      });
    }

    // 2. Take one copy, only if one is left
    const taken = await booksCollection.updateOne(
      { _id: new ObjectId(bookId), availableCopies: { $gt: 0 } },
      { $inc: { availableCopies: -1 } },
    );

    if (taken.modifiedCount === 0) {
      return res.status(409).json({
        code: "NO_COPIES",
        error: "This book is not available right now.",
      });
    }

    // 3. Save the borrow record
    const borrowDate = new Date();
    const returnDate = new Date(borrowDate);
    returnDate.setDate(returnDate.getDate() + 14);

    try {
      const result = await borrowsCollection.insertOne({
        bookId,
        bookTitle,
        bookImage,
        userEmail,
        borrowDate,
        returnDate,
      });
      return res.status(201).json({ success: true, id: result.insertedId });
    } catch (err) {
      // saving failed, so give the copy back
      await booksCollection.updateOne(
        { _id: new ObjectId(bookId) },
        { $inc: { availableCopies: 1 } },
      );

      if (err.code === 11000) {
        return res.status(409).json({
          code: "ALREADY_BORROWED",
          error: "You have already borrowed this book.",
        });
      }
      throw err;
    }
  } catch (err) {
    res.status(500).json({ error: "Could not save the borrow." });
  }
});

app.get("/borrows", async (req, res) => {
  try {
    // Prefer the authenticated user's email; fall back to ?email= for direct/browser access.
    let userEmail = req.query?.email;

    const authHeader = req?.headers?.authorization;
    if (authHeader) {
      try {
        const token = authHeader.split(" ")[1];
        if (token) {
          const JWKS = createRemoteJWKSet(
            new URL(`${process.env.CLIENT_URL}/api/auth/jwks`),
          );
          const { payload } = await jwtVerify(token, JWKS);
          userEmail = payload?.email || userEmail;
        }
      } catch (err) {
        // Invalid token: fall back to the email query param if provided.
      }
    }

    const query = userEmail ? { userEmail } : {};
    const borrows = await borrowsCollection
      .find(query)
      .sort({ borrowDate: -1 })
      .toArray();

    res.json(borrows);
  } catch (err) {
    console.error("Error occurred while fetching borrows:", err);
    res.status(500).json({ error: "Could not fetch borrows." });
  }
});
app.delete("/borrows/:id", verifyToken, async (req, res) => {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ error: "Invalid borrow id." });
    }

    const { userEmail } = req.body;
    const borrow = await borrowsCollection.findOne({
      _id: new ObjectId(id),
      userEmail,
    });

    if (!borrow) {
      return res
        .status(404)
        .json({ error: "Borrow not found, or it isn't yours." });
    }

    await borrowsCollection.deleteOne({ _id: borrow._id });
    await booksCollection.updateOne(
      { _id: new ObjectId(borrow.bookId) },
      { $inc: { availableCopies: 1 } },
    );

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: "Could not return the book." });
  }
});
app.get("/latest-books", async (req, res) => {
  try {
    const books = await booksCollection
      .find({})
      .sort({ createdAt: -1, _id: -1 })
      .limit(6)
      .toArray();
    res.json(books);
  } catch (err) {
    res.status(500).json({ error: "Could not load the latest books." });
  }
});

app.listen(port, () => {
  console.log(`My app is listening on port ${port}`);
});
