import type { UrlSegment } from "../../app/lib/types";

// The Compatibility corpus: Export keys (bundle version 1) as the app produced
// them when each entry was added, and the Library each must import to.
// Synthetic data only. Grow-only, like share-links.ts: never remove an entry
// or change its `key`, a pasted literal.

export interface LibraryContents {
  folders: { name: string; parent: string | null }[];
  urls: { title: string; folder: string | null; originalUrl: string; segments: UrlSegment[]; createdAt: number }[];
}

export interface ExportKeyEntry {
  name: string;
  /** The Export key, frozen. */
  key: string;
  /** The message shown after importing it. */
  message: string;
  /** The Library after importing it into an empty one. */
  library: LibraryContents;
}

export const EXPORT_KEYS: ExportKeyEntry[] = [
  {
    name: "a single URL",
    message: "Imported 1 URL.",
    library: {
      "folders": [],
      "urls": [
        {
          "title": "Docs link",
          "folder": null,
          "originalUrl": "https://example.com/docs/getting-started?lang=en#install",
          "segments": [
            {
              "id": "seg-1765000000000-55",
              "type": "protocol",
              "label": "Protocol",
              "value": "https",
              "description": "The protocol used to access the resource"
            },
            {
              "id": "seg-1765000000000-56",
              "type": "host",
              "label": "Host",
              "value": "example.com",
              "description": "The domain name of the server"
            },
            {
              "id": "seg-1765000000000-57",
              "type": "pathname",
              "label": "Path",
              "value": "docs",
              "description": "The path to the resource on the server"
            },
            {
              "id": "seg-1765000000000-58",
              "type": "pathname",
              "label": "Path",
              "value": "getting-started",
              "description": "The path to the resource on the server"
            },
            {
              "id": "seg-1765000000000-59",
              "type": "search-param",
              "label": "Param: lang",
              "value": "lang=en",
              "description": "Language of the docs"
            },
            {
              "id": "seg-1765000000000-60",
              "type": "hash",
              "label": "Fragment",
              "value": "install",
              "description": "Jumps to the install steps"
            }
          ],
          "createdAt": 1765000000001
        }
      ]
    },
    key: "tdPBbtQwEAbgV7GGq5ftHnYLlqoKCRCtOHCAE9rD4AyxhWNbnsmqVbXvjpw2XS9sKzg0p8TJaD7_ntzBjgr7FMGsNNBNTkWoeydgVueb9dl8aeh8ISupeGIw37caxhLq3d3jm9sPU_VVByaOIWgQL4HAwPtkWQUff4GGVHzvI4ZvJYABJ5LZLJd0g0MO9NqmYdkly8ueRHzsFyxYPZcBY39B8ZWPLBgCaGDqB4pyT_AdmLqyOEIv1mvQILe5InJJkmyqpQF_UO3-5bC0wzDSDAINHbEtPssUDHx1pOZ6NTJ1SpJCa4lZiSNViNNYLMFeP23ZHCwusTSOT_ePs6EJ46SkSwP6qCIOpNLPCcBUdlSebX_eRIHianUbBYprCPUMTqeA4urm212rFP8V8eZ_EH_MwEt43h48TFisW2QsOByZCg5G1flraA_j-BfpM8Z-xP7xXKYcnwFszpqhQHZN448FpwFvuh6G_7jr9ThknlN4-EixUGbYbzXYQnjin17tt_vf",
  },
  {
    name: "a folder with a subfolder and URLs",
    message: "Imported 2 folders and 2 URLs.",
    library: {
      "folders": [
        {
          "name": "Work",
          "parent": null
        },
        {
          "name": "Reports",
          "parent": "Work"
        }
      ],
      "urls": [
        {
          "title": "Shop search",
          "folder": "Work",
          "originalUrl": "https://shop.example.com/search?p1=value1&p2=value2&p3=value3&p4=value4&p5=value5&p6=value6&p7=value7&p8=value8&p9=value9&p10=value10&p11=value11&p12=value12&p13=value13&p14=value14&p15=value15&p16=value16",
          "segments": [
            {
              "id": "seg-1765000000000-61",
              "type": "protocol",
              "label": "Protocol",
              "value": "https",
              "description": "The protocol used to access the resource"
            },
            {
              "id": "seg-1765000000000-62",
              "type": "host",
              "label": "Host",
              "value": "shop.example.com",
              "description": "The domain name of the server"
            },
            {
              "id": "seg-1765000000000-63",
              "type": "pathname",
              "label": "Path",
              "value": "search",
              "description": "The path to the resource on the server"
            },
            {
              "id": "seg-1765000000000-64",
              "type": "search-param",
              "label": "Param: p1",
              "value": "p1=value1",
              "description": "Query parameter \"p1\" with value \"value1\""
            },
            {
              "id": "seg-1765000000000-65",
              "type": "search-param",
              "label": "Param: p2",
              "value": "p2=value2",
              "description": "Query parameter \"p2\" with value \"value2\""
            },
            {
              "id": "seg-1765000000000-66",
              "type": "search-param",
              "label": "Param: p3",
              "value": "p3=value3",
              "description": "Query parameter \"p3\" with value \"value3\""
            },
            {
              "id": "seg-1765000000000-67",
              "type": "search-param",
              "label": "Param: p4",
              "value": "p4=value4",
              "description": "Query parameter \"p4\" with value \"value4\""
            },
            {
              "id": "seg-1765000000000-68",
              "type": "search-param",
              "label": "Param: p5",
              "value": "p5=value5",
              "description": "Query parameter \"p5\" with value \"value5\""
            },
            {
              "id": "seg-1765000000000-69",
              "type": "search-param",
              "label": "Param: p6",
              "value": "p6=value6",
              "description": "Query parameter \"p6\" with value \"value6\""
            },
            {
              "id": "seg-1765000000000-70",
              "type": "search-param",
              "label": "Param: p7",
              "value": "p7=value7",
              "description": "Query parameter \"p7\" with value \"value7\""
            },
            {
              "id": "seg-1765000000000-71",
              "type": "search-param",
              "label": "Param: p8",
              "value": "p8=value8",
              "description": "Query parameter \"p8\" with value \"value8\""
            },
            {
              "id": "seg-1765000000000-72",
              "type": "search-param",
              "label": "Param: p9",
              "value": "p9=value9",
              "description": "Query parameter \"p9\" with value \"value9\""
            },
            {
              "id": "seg-1765000000000-73",
              "type": "search-param",
              "label": "Param: p10",
              "value": "p10=value10",
              "description": "Query parameter \"p10\" with value \"value10\""
            },
            {
              "id": "seg-1765000000000-74",
              "type": "search-param",
              "label": "Param: p11",
              "value": "p11=value11",
              "description": "Query parameter \"p11\" with value \"value11\""
            },
            {
              "id": "seg-1765000000000-75",
              "type": "search-param",
              "label": "Param: p12",
              "value": "p12=value12",
              "description": "Query parameter \"p12\" with value \"value12\""
            },
            {
              "id": "seg-1765000000000-76",
              "type": "search-param",
              "label": "Param: p13",
              "value": "p13=value13",
              "description": "Query parameter \"p13\" with value \"value13\""
            },
            {
              "id": "seg-1765000000000-77",
              "type": "search-param",
              "label": "Param: p14",
              "value": "p14=value14",
              "description": "Query parameter \"p14\" with value \"value14\""
            },
            {
              "id": "seg-1765000000000-78",
              "type": "search-param",
              "label": "Param: p15",
              "value": "p15=value15",
              "description": "Query parameter \"p15\" with value \"value15\""
            },
            {
              "id": "seg-1765000000000-79",
              "type": "search-param",
              "label": "Param: p16",
              "value": "p16=value16",
              "description": "Query parameter \"p16\" with value \"value16\""
            }
          ],
          "createdAt": 1765000000004
        },
        {
          "title": "Quarterly report",
          "folder": "Reports",
          "originalUrl": "https://subdomain.example.com:8443/section-1-with-a-fairly-long-name/section-2-with-a-fairly-long-name/section-3-with-a-fairly-long-name/section-4-with-a-fairly-long-name/section-5-with-a-fairly-long-name/section-6-with-a-fairly-long-name/section-7-with-a-fairly-long-name/section-8-with-a-fairly-long-name/section-9-with-a-fairly-long-name/section-10-with-a-fairly-long-name/section-11-with-a-fairly-long-name/section-12-with-a-fairly-long-name?token=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789&page=2#results",
          "segments": [
            {
              "id": "seg-1765000000000-80",
              "type": "protocol",
              "label": "Protocol",
              "value": "https",
              "description": "The protocol used to access the resource"
            },
            {
              "id": "seg-1765000000000-81",
              "type": "host",
              "label": "Host",
              "value": "subdomain.example.com",
              "description": "The domain name of the server"
            },
            {
              "id": "seg-1765000000000-82",
              "type": "port",
              "label": "Port",
              "value": "8443",
              "description": "The port number on the server"
            },
            {
              "id": "seg-1765000000000-83",
              "type": "pathname",
              "label": "Path",
              "value": "section-1-with-a-fairly-long-name",
              "description": "The path to the resource on the server"
            },
            {
              "id": "seg-1765000000000-84",
              "type": "pathname",
              "label": "Path",
              "value": "section-2-with-a-fairly-long-name",
              "description": "The path to the resource on the server"
            },
            {
              "id": "seg-1765000000000-85",
              "type": "pathname",
              "label": "Path",
              "value": "section-3-with-a-fairly-long-name",
              "description": "The path to the resource on the server"
            },
            {
              "id": "seg-1765000000000-86",
              "type": "pathname",
              "label": "Path",
              "value": "section-4-with-a-fairly-long-name",
              "description": "The path to the resource on the server"
            },
            {
              "id": "seg-1765000000000-87",
              "type": "pathname",
              "label": "Path",
              "value": "section-5-with-a-fairly-long-name",
              "description": "The path to the resource on the server"
            },
            {
              "id": "seg-1765000000000-88",
              "type": "pathname",
              "label": "Path",
              "value": "section-6-with-a-fairly-long-name",
              "description": "The path to the resource on the server"
            },
            {
              "id": "seg-1765000000000-89",
              "type": "pathname",
              "label": "Path",
              "value": "section-7-with-a-fairly-long-name",
              "description": "The path to the resource on the server"
            },
            {
              "id": "seg-1765000000000-90",
              "type": "pathname",
              "label": "Path",
              "value": "section-8-with-a-fairly-long-name",
              "description": "The path to the resource on the server"
            },
            {
              "id": "seg-1765000000000-91",
              "type": "pathname",
              "label": "Path",
              "value": "section-9-with-a-fairly-long-name",
              "description": "The path to the resource on the server"
            },
            {
              "id": "seg-1765000000000-92",
              "type": "pathname",
              "label": "Path",
              "value": "section-10-with-a-fairly-long-name",
              "description": "The path to the resource on the server"
            },
            {
              "id": "seg-1765000000000-93",
              "type": "pathname",
              "label": "Path",
              "value": "section-11-with-a-fairly-long-name",
              "description": "The path to the resource on the server"
            },
            {
              "id": "seg-1765000000000-94",
              "type": "pathname",
              "label": "Path",
              "value": "section-12-with-a-fairly-long-name",
              "description": "The path to the resource on the server"
            },
            {
              "id": "seg-1765000000000-95",
              "type": "search-param",
              "label": "Param: token",
              "value": "token=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789",
              "description": "A very long token value. This description is long too, so it has to wrap across several lines on a phone. This description is long too, so it has to wrap across several lines on a phone. This description is long too, so it has to wrap across several lines on a phone. "
            },
            {
              "id": "seg-1765000000000-96",
              "type": "search-param",
              "label": "Param: page",
              "value": "page=2",
              "description": "Query parameter \"page\" with value \"2\""
            },
            {
              "id": "seg-1765000000000-97",
              "type": "hash",
              "label": "Fragment",
              "value": "results",
              "description": "A fragment identifier for a section of the page"
            }
          ],
          "createdAt": 1765000000005
        }
      ]
    },
    key: "7ZhNj9s2EIb_CsECOsm7or5lYBHk0KK9NW2KHrp74MpjS4gsEiS9ySLY_17oy6Y2kskIVZAC8WlsjIePR-N5Z_gZP4GQJavxlrgYPnEmFOzeKrwlSRx5w8vFu1JArpgoQeLtP5971992eIt3BLuYUwG1-vn8aX2qKhfX9Ah4i_9m4gN2cS6ATkT3X9xxPH8iXndKH-8PaD6W8yGDlwcXn0TVsQ7sz6_DqVJVTbw_C8aRBCryAruYifJQ1rT6S1R4iwuluNze3sqC8Rv4RI-8gpucHW87_zec3D3R6gTE4X5n-Q4POitweNhZocOjzoocHndW7PCksxKHp52VOjzrrMzhxOtDew4nwzHE4aQ_iPgOJ_1RJHA46Q8jocNJfxyJHE76A0mMXSzhcIRadZkpm1RIOGxGT3sTt8l55k1uuGCK5azCLq7oIzQp-f3yURt3yBJ28Q5kLkqu2orC7wtAw_fRScIOKYZonoOUSBWABEh2EjngpgLmWPwLS8Gk0jh-7d4ODK-f0CTOjh1pWaOmkBDbtxQSxBOIqwyBlg-qirYMtXxQVegcQyFNJIOqosmB_uMRq20xwgtGd8iGU0GPIxRBj1vEicZzrtAvkN6dQDyjNgYoEOgec3KP0cdSFaj9CrrvopB7fBUssgbzdbDhD2MD5k-C-Qaw2Bos0MGG_68NWDAJFhjAEmuwUAcb2okNWDgJFhrAUmuwSAcbupsNWDQJFhnAMmuwWAcbmq0NWDwJFl8HSzxrsEQHG3q_DVgyCZYYwIg1WKqDDVJkA5ZOgqUGMN8aLNPBBmW0AcsmwTIDWGDfYL1Rhz0rtVWP9aabrGeg-4r2P-7_59nBim5GAgwakNhrABmJwGWasaKb1gFiEILEXgjISAku85UV3bQYEIMaJPZqQEZycJn4rOimFYEYJCGxlwQy0oTLDGpFNy0LxKALib0ukJEwjKZiM920NpBWHB5mF5GwIZ_cP3xt_3h3okKBqJ6RaDeb-SXk9NgNsPqcu03DMLiVkDf0G7JpKDd0s6elqJ43FasPm2ZgPXv4Ro_A6BEaPSKjR2z0SIweqdEjM3oQz-xiziqZTesbxT5AfUctXxuP-EEYxUma_bBMlsPpAe78nwTIU9XeCNjst6n3_ey3KbHeb6f-_P_dkptqU1nfhM4J6d4OIE2_mc4FEwrVp-MjCPutNv3K5drQ5lbYu9NwCeFsP1iDMFpCONvm1yCMlxDOyswahMkSwlmZW4MwXUI4K7NrEGZLCGdlfgXCzFtCODtmrEFIlhDOjjlrEPqLOvbsmLUG4jJR-Zaqki1Slfkxcw1E652-HXE13B8j72rWF8_5LXpq1tWmELrn0K2oN-h9UUqk-aJSDl7MRZKhUqGCyqY-PgrKEc0FkxJJeAJBK1SVNcimWCjiBav_FwGvVrP9HRA9gH5V0O4YNrcE9ACvrwkMF1OZNnUUVBYazC-CtquMRnJZc16XwL53RuUOalXuSxBozwSiqO8cwyLQ_rYrNxbRy8PLvw",
  },
  {
    name: "unicode folder and title names",
    message: "Imported 1 folder and 1 URL.",
    library: {
      "folders": [
        {
          "name": "Reisen ✈️ 旅行",
          "parent": null
        }
      ],
      "urls": [
        {
          "title": "Über uns — 例え 🎉",
          "folder": "Reisen ✈️ 旅行",
          "originalUrl": "https://例え.jp/パス/ページ?q=café&emoji=🎉&city=Zürich#über-uns",
          "segments": [
            {
              "id": "seg-1765000000000-98",
              "type": "protocol",
              "label": "Protocol",
              "value": "https",
              "description": "日本語の説明"
            },
            {
              "id": "seg-1765000000000-99",
              "type": "host",
              "label": "Host",
              "value": "xn--r8jz45g.jp",
              "description": "Beschreibung auf Deutsch: Größe"
            },
            {
              "id": "seg-1765000000000-100",
              "type": "pathname",
              "label": "Path",
              "value": "%E3%83%91%E3%82%B9",
              "description": "وصف باللغة العربية"
            },
            {
              "id": "seg-1765000000000-101",
              "type": "pathname",
              "label": "Path",
              "value": "%E3%83%9A%E3%83%BC%E3%82%B8",
              "description": "Emoji 🎉🚀 and accents: café"
            },
            {
              "id": "seg-1765000000000-102",
              "type": "search-param",
              "label": "Param: q",
              "value": "q=café",
              "description": "Ελληνικά"
            },
            {
              "id": "seg-1765000000000-103",
              "type": "search-param",
              "label": "Param: emoji",
              "value": "emoji=🎉",
              "description": "日本語の説明"
            },
            {
              "id": "seg-1765000000000-104",
              "type": "search-param",
              "label": "Param: city",
              "value": "city=Zürich",
              "description": "Beschreibung auf Deutsch: Größe"
            },
            {
              "id": "seg-1765000000000-105",
              "type": "hash",
              "label": "Fragment",
              "value": "%C3%BCber-uns",
              "description": "وصف باللغة العربية"
            }
          ],
          "createdAt": 1765000000007
        }
      ]
    },
    key: "rZTLaxNBHMf_leEn6WnTZPtMFoI0NT5uInhRephsptkJm93tzGxpLIG-hPqgIiiVEgwexKYEwYPatNVL7nveXLsScrN_guwmMVtjQ33saXYY5vOZ3e93VmGZME5NAxRZArJimUyQ3JwARZ6dmY73HwlylBFVmIwSDsr91d7SWzlQICeDBBZmxBCZn7OGresSGLhIQIE7hHJioNPK9vfDZ6i9-7Dz5ilIoDKCf0ObKS9IYDO9C-qDS5lfiIIK3d-8WckShmyDo9O1F-jb1yfe-jY6q-48AglMRvPUwPpdpoMCmhAWV2Kx7prxghXzNp97G42Yt7nnbZ54G4dXl1IqXmzWxkjRLNCUv8uYSkUpda95wqiqXWmeZAmL2gYHCTjJF4khuprU9-IkHz333aLJhG9asnxRi5nCVE0dJNBxlvhGtwdTy1i3SV8SJMgRrjJqieDfQHv3bbtS7xy89tbfdw7q7Vc7UJYupiYHVM3kIkS82X3t01aMaJQlCg-mpvPjBWsImyZc1RihWdvII2wvomvEFlzVFHSDNT81q2SUhRyPhw6PhRakIXR4LLSQSiQzGUlMRpJyMJiIpJNDOq1t92NrHbn77rvWVmvLPXJryB-6DfeDu9967NZG-8h_4zPXG6Tn-2KJIbGMH5cgdGfVvTWEjRzCquqHQ0FBoEZ7TQy8OMFM1aIWZrh4zo3hooKWQn69qA65OC-dY-fY-ex8cRrOkVMfjZ68LDpoRAg_aMg_hlWOT13Wwa9iSCHczP8d3elQgzDXQi7XGQ56H47KvB-Pwc3w56lduPA2nC0vlH8A",
  },
];
